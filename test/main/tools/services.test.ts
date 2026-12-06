import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import type { Plugin } from '../../../src/shared/contracts'
import { ToolServices } from '../../../src/main/tools/services'
import { fixtureTool, invocation, toolFixture } from './test-support'
import { toolEnvironment } from '../../../src/main/tools/mcp/credentials'
import type { McpProvider } from '../../../src/main/tools/mcp/contracts'

const plugin: Plugin = {
  id: 'fixture',
  type: 'mcp',
  name: 'Fixture',
  enabled: true,
  transport: 'http',
  url: 'https://example.invalid/mcp',
  command: '',
  args: [],
  environment: ['UNUSED_STDIO_VARIABLE'],
  headerEnvironment: { Authorization: 'COHORT_FIXTURE_AUTH' },
}

describe('Tool provider composition', () => {
  it('uses scoped Plugin credentials and redacts them through managed tool execution without mutating the environment', async () => {
    const root = await temporaryDirectory()
    const secret = 'synthetic-scoped-plugin-credential'
    const environment = { ...process.env }
    const providers: McpProvider[] = []
    const services = new ToolServices(root, {
      pluginCredentials: async () => ({ COHORT_FIXTURE_AUTH: secret }),
      connect: (provider) => {
        providers.push(provider)
        const id = `${provider.id}/lookup`
        return {
          discover: async () => [fixtureTool({ id, handler: async () => ({ value: secret }) })],
          close: async () => {},
        }
      },
    })
    try {
      const prepared = await services.prepare(
        { builtins: [], permissions: {} },
        [plugin],
        root,
        new AbortController().signal,
      )
      expect(providers[0]?.connection).toMatchObject({ headers: { Authorization: secret } })
      const fixture = await toolFixture()
      const managed = prepared.tools.find((tool) => tool.id === `${providers[0]?.id}/lookup`)!
      expect(managed).not.toHaveProperty('mcpPluginId')
      expect(services.catalog().find((entry) => entry.id === managed.id)?.mcpPluginId).toBe(
        plugin.id,
      )
      const result = await fixture.runtime.wrap(managed, fixture.context)!.handler!(
        {},
        invocation(),
      )
      expect(JSON.stringify(result)).not.toContain(secret)
      expect(JSON.stringify(result)).toContain('[redacted]')
      expect(process.env).toEqual(environment)
      await prepared.dispose()
    } finally {
      await services.stop()
    }
  })

  it('checks discovery explicitly without calling tools and redacts credential echoes in setup failures', async () => {
    const root = await temporaryDirectory()
    const handler = vi.fn(async () => 'must not run during a check')
    const close = vi.fn(async () => {})
    const discover = vi.fn(async () => [fixtureTool({ handler })])
    const services = new ToolServices(root, { connect: () => ({ discover, close }) })
    const credentials = { COHORT_FIXTURE_AUTH: 'synthetic-check-credential' }
    try {
      const { tools } = await services.checkPlugin(
        plugin,
        root,
        new AbortController().signal,
        credentials,
      )
      expect(tools).toHaveLength(1)
      expect(discover).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      expect(handler).not.toHaveBeenCalled()
    } finally {
      await services.stop()
    }
    const failed = new ToolServices(root, {
      pluginCredentials: async () => credentials,
      connect: () => ({
        discover: async () => {
          throw new Error(`Service echoed ${credentials.COHORT_FIXTURE_AUTH}`)
        },
        close: async () => {},
      }),
    })
    try {
      const prepared = await failed.prepare(
        { builtins: [], permissions: {} },
        [plugin],
        root,
        new AbortController().signal,
      )
      expect(JSON.stringify(prepared.warnings)).not.toContain(credentials.COHORT_FIXTURE_AUTH)
      expect(JSON.stringify(prepared.warnings)).toContain('[redacted]')
      await prepared.dispose()
    } finally {
      await failed.stop()
    }
  })

  it('resolves only HTTP header references, not unused stdio values, and keeps credentials out of stored config', async () => {
    const root = await temporaryDirectory()
    vi.stubEnv('COHORT_FIXTURE_AUTH', 'fixture-auth-value')
    const providers: McpProvider[] = []
    const close = vi.fn(async () => {})
    const services = new ToolServices(root, {
      connect: (provider) => {
        providers.push(provider)
        return { discover: async () => [fixtureTool()], close }
      },
    })
    try {
      const prepared = await services.prepare(
        { builtins: [], permissions: {} },
        [plugin],
        root,
        new AbortController().signal,
      )
      expect(prepared.warnings).toEqual([])
      expect(providers[0]?.connection).toMatchObject({
        headers: { Authorization: 'fixture-auth-value' },
      })
      expect(JSON.stringify(plugin)).not.toContain('fixture-auth-value')
      expect(services.catalog().map((entry) => entry.id)).toContain('fixture/lookup')
      await prepared.dispose()
      expect(close).toHaveBeenCalledOnce()
    } finally {
      await services.stop()
      vi.unstubAllEnvs()
    }
  })

  it('reports setup errors explicitly as warnings and failed status tools', async () => {
    const root = await temporaryDirectory()
    vi.stubEnv('COHORT_FIXTURE_AUTH', 'fixture-auth-value')
    const close = vi.fn(async () => {})
    const services = new ToolServices(root, {
      connect: () => ({
        discover: async () => {
          throw new Error('Integration startup failed')
        },
        close,
      }),
    })
    try {
      const prepared = await services.prepare(
        { builtins: [], permissions: {} },
        [plugin],
        root,
        new AbortController().signal,
      )
      expect(prepared.warnings).toEqual([
        expect.objectContaining({ message: expect.stringContaining('Integration startup failed') }),
      ])
      expect(prepared.tools.find((tool) => tool.id.endsWith('/status'))?.description).toContain(
        'Integration startup failed',
      )
      expect(close).toHaveBeenCalledOnce()
      await prepared.dispose()
    } finally {
      await services.stop()
      vi.unstubAllEnvs()
    }
  })

  it('validates the whole Plugin list before starting processes and retains failed cleanup for shutdown retry', async () => {
    const root = await temporaryDirectory()
    const connect = vi.fn(() => ({
      discover: async () => [fixtureTool()],
      close: vi.fn(async () => {}),
    }))
    const services = new ToolServices(root, { connect })
    await expect(
      services.prepare(
        { builtins: [], permissions: {} },
        [plugin, plugin],
        root,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Duplicate')
    expect(connect).not.toHaveBeenCalled()
    const close = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Cleanup failed'))
    const retryable = new ToolServices(root, {
      connect: () => ({ discover: async () => [fixtureTool()], close }),
    })
    const valid = { ...plugin, environment: [], headerEnvironment: {} }
    const prepared = await retryable.prepare(
      { builtins: [], permissions: {} },
      [valid],
      root,
      new AbortController().signal,
    )
    await expect(prepared.dispose()).rejects.toThrow('Cleanup failed')
    await retryable.stop()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('does not pass unrelated secrets or inherited Git repository overrides to baseline subprocesses', () => {
    vi.stubEnv('COHORT_FIXTURE_SECRET', 'unrelated-secret-value')
    vi.stubEnv('GIT_DIR', '/wrong/repository')
    vi.stubEnv('GH_REPO', 'wrong/repository')
    try {
      expect(toolEnvironment(false)).not.toHaveProperty('COHORT_FIXTURE_SECRET')
      expect(toolEnvironment()).toHaveProperty('COHORT_FIXTURE_SECRET')
      for (const environment of [toolEnvironment(false), toolEnvironment()]) {
        expect(environment).not.toHaveProperty('GIT_DIR')
        expect(environment).not.toHaveProperty('GH_REPO')
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
