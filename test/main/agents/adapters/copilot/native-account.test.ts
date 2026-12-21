import { access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CopilotAccount } from '../../../../../src/main/agents/adapters/copilot/account'
import { CopilotAdapter } from '../../../../../src/main/agents/adapters/copilot/adapter'
import { agentRequest } from '../../../../support/agent-runtime'
import { codexServer } from '../../../../support/codex-server'
import { temporaryDirectory, testGit } from '../../../../support/project'
import { modelAccountEnvironment } from '../../../../support/model-account-environment'

describe('bundled Copilot account protocol', () => {
  it('only probes the CLI on Connect and does not use ambient tokens when the CLI is signed out', async () => {
    const directory = await temporaryDirectory()
    const bin = join(directory, 'external-bin')
    await mkdir(bin)
    const called = join(bin, 'gh-invoked')
    if (process.platform !== 'win32') {
      await writeFile(join(bin, 'gh'), `#!/bin/sh\n: > "$0-invoked"\nexit 1\n`, { mode: 0o700 })
    }
    const env = {
      ...modelAccountEnvironment(join(directory, 'external-home')),
      PATH: bin,
      GH_TOKEN: 'unselected-fixture-token',
      COPILOT_GITHUB_TOKEN: 'unselected-fixture-token',
    }
    const profile = join(directory, 'app-account')
    const account = new CopilotAccount(profile, () => env)
    await expect(account.check(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    await expect(account.logout(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    await expect(access(profile)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(account.login(AbortSignal.timeout(15_000))).rejects.toThrow(
      'Sign in with the GitHub Copilot CLI or gh',
    )
    if (process.platform !== 'win32') await expect(access(called)).resolves.toBeUndefined()
    await expect(account.check(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
  }, 30_000)
})

it('discovers AGENTS.md only for Project turns through the bundled Copilot runtime', async () => {
  const directory = await temporaryDirectory()
  await testGit(directory, 'init', '--quiet')
  const instructions = 'Fixture Copilot project instructions.'
  await writeFile(join(directory, 'AGENTS.md'), `${instructions}\n`)
  const server = await codexServer()
  const adapter = new CopilotAdapter(join(directory, 'copilot'))
  const request = agentRequest({
    directory,
    agent: {
      ...agentRequest().agent,
      model: 'gpt-4.1',
      provider: { type: 'openai', baseUrl: server.url, wireApi: 'completions' },
    },
  })
  try {
    await adapter.invoke(request)
    expect(JSON.stringify(server.requests[0])).not.toContain(instructions)
    await adapter.invoke({ ...request, discoverProjectInstructions: true })
    expect(JSON.stringify(server.requests[1])).toContain(instructions)
  } finally {
    await adapter.stop()
    await server.close()
  }
}, 60_000)
