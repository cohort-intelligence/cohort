import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CopilotClient } from '@github/copilot-sdk'
import { CopilotAccount } from '../../../../../src/main/agents/adapters/copilot/account'
import { CopilotAdapter } from '../../../../../src/main/agents/adapters/copilot/adapter'
import { closeCopilotClient } from '../../../../../src/main/agents/adapters/copilot/client'
import { agentRequest } from '../../../../support/agent-runtime'
import { codexServer } from '../../../../support/codex-server'
import { temporaryDirectory, testGit } from '../../../../support/project'
import { modelAccountEnvironment } from '../../../../support/model-account-environment'

describe('bundled Copilot account protocol', () => {
  it('checks an isolated logged-out account and can create the auth-only session without sending a model prompt', async () => {
    const directory = await temporaryDirectory()
    const env = modelAccountEnvironment(join(directory, 'home'))
    const account = new CopilotAccount(
      directory,
      () => env,
      (options) => new CopilotClient({ ...options, useLoggedInUser: false }),
    )
    await expect(account.check(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    const client = new CopilotClient({
      mode: 'empty',
      baseDirectory: directory,
      workingDirectory: directory,
      env,
      useLoggedInUser: false,
      logLevel: 'error',
    })
    try {
      await client.start()
      const session = await client.createSession({
        skipCustomInstructions: true,
        availableTools: [],
      })
      expect(typeof session.rpc.accounts.login.begin).toBe('function')
      expect(typeof session.rpc.accounts.login.advance).toBe('function')
      expect(typeof session.rpc.accounts.login.cancel).toBe('function')
    } finally {
      expect(await closeCopilotClient(client, directory)).toEqual([])
    }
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
