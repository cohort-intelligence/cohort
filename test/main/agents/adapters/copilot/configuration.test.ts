import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../../../support/project'
import { runtimeEnvironment } from '../../../../../src/main/agents/runtime/environment'
import { callbacks, sdk, setup } from './test-support'

describe('Copilot adapter configuration', () => {
  it('does not start MCP servers in read-only discussions; writable sessions pass only named environment values', async () => {
    const { harness, context } = await setup()
    vi.stubEnv('COHORT_TEST_TOKEN', 'not-a-real-token')
    try {
      context.project.team.plugins = [
        {
          id: 'plugin',
          name: 'Test plugin',
          enabled: true,
          type: 'mcp',
          transport: 'stdio',
          command: 'node',
          args: [],
          url: '',
          environment: ['COHORT_TEST_TOKEN'],
        },
      ]
      context.member.plugins = ['plugin']
      await harness.run(context, 'hello', [], callbacks())
      expect(sdk.configs[0]!.mcpServers).toEqual({})
      context.readOnly = false
      await harness.run(context, 'hello', [], callbacks())
      expect(sdk.configs[1]!.mcpServers?.plugin).toMatchObject({
        env: { COHORT_TEST_TOKEN: 'not-a-real-token' },
      })
      expect(sdk.configs[1]!.mcpOAuthTokenStorage).toBe('in-memory')
      expect(JSON.stringify(context.project.team)).not.toContain('not-a-real-token')
      await harness.stop()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reloads skill content changes rather than retaining captured skill configuration', async () => {
    const { harness, context } = await setup()
    const skills = join(context.directory, 'skills')
    await mkdir(skills)
    await writeFile(join(skills, 'SKILL.md'), 'first harmless skill')
    context.project.team.plugins = [
      { id: 'skill', name: 'Skill', enabled: true, type: 'skill', directory: 'skills' },
    ]
    context.member.plugins = ['skill']
    await harness.run(context, 'first', [], callbacks())
    await writeFile(join(skills, 'SKILL.md'), 'updated harmless skill')
    await harness.run(context, 'second', [], callbacks())
    expect(sdk.configs).toHaveLength(2)
    await harness.stop()
  })

  it('allows CLI discovery without importing ambient tokens or profile overrides', async () => {
    const { harness, runtimeDirectory } = await setup()
    vi.stubEnv('COPILOT_GITHUB_TOKEN', 'unselected-fixture-token')
    vi.stubEnv('COPILOT_HOME', 'unselected-copilot-profile')
    vi.stubEnv('GH_CONFIG_DIR', 'unselected-gh-profile')
    vi.stubEnv('GH_TOKEN', 'unselected-gh-token')
    try {
      await harness.connect()
      const options = sdk.clients[0]!
      const profile = join(runtimeDirectory, 'account')
      expect(options.connection).toEqual({})
      expect(options.baseDirectory).toBe(profile)
      expect(options.env).toMatchObject({
        TMPDIR: join(profile, 'temp'),
        COPILOT_DISABLE_LOGIN_SHELL_ENV: '1',
      })
      expect(options.env?.PATH).toBe(runtimeEnvironment().PATH)
      expect(options.env?.GH_CONFIG_DIR).toBeUndefined()
      expect(JSON.stringify(options)).not.toContain('unselected-')
    } finally {
      vi.unstubAllEnvs()
      await harness.stop()
    }
  })

  it('finds nvm tools from a Finder-style PATH without replacing the inherited toolchain', async () => {
    if (process.platform === 'win32') return
    const nvm = await temporaryDirectory()
    for (const version of ['v9.11.2', 'v24.21.0', 'v22.12.0', 'not-a-version']) {
      await mkdir(join(nvm, 'versions', 'node', version, 'bin'), { recursive: true })
    }
    vi.stubEnv('NVM_DIR', nvm)
    vi.stubEnv('PATH', '/usr/bin:/bin')
    try {
      const paths = runtimeEnvironment().PATH!.split(delimiter)
      expect(paths.slice(0, 2)).toEqual(['/usr/bin', '/bin'])
      expect(paths.filter((path) => path.startsWith(nvm))).toEqual([
        join(nvm, 'versions', 'node', 'v24.21.0', 'bin'),
        join(nvm, 'versions', 'node', 'v22.12.0', 'bin'),
        join(nvm, 'versions', 'node', 'v9.11.2', 'bin'),
      ])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
