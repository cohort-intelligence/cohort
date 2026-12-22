import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentRuntime } from '../../src/main/agents/runtime-factory'
import { CopilotAccount } from '../../src/main/agents/adapters/copilot/account'
import { StoragePaths } from '../../src/main/storage/paths'
import type { AgentRequest } from '../../src/main/agents/runtime/interfaces/runtime'

async function smoke(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'cohort-agent-smoke-'))
  const workspace = join(root, 'empty-workspace')
  // Exercise the installed platform bundle without changing the parent environment.
  for (const name of Object.keys(process.env)) {
    if (name.toLowerCase() === 'copilot_cli_path') delete process.env[name]
  }
  const data = join(root, 'sdk-state')
  const runtime = createAgentRuntime(data)
  try {
    await mkdir(workspace)
    console.log(
      'Using the portable Agent runtime with the bundled Copilot backend in an empty workspace; no project files are sent.',
    )
    await new CopilotAccount(new StoragePaths(data).modelAccount('copilot')).login(
      AbortSignal.timeout(15_000),
    )
    const connection = await runtime.connect()
    if (!connection.authenticated || connection.status !== 'ready')
      throw new Error(connection.error ?? 'Sign in with GitHub Copilot CLI or gh, then retry.')
    if (!connection.models.length) throw new Error('No models are available to this account.')
    console.log(`Available models: ${connection.models.map((model) => model.id).join(', ')}`)
    const request: AgentRequest = {
      key: 'harmless-smoke',
      agent: { id: 'greeter', concurrencyKey: 'smoke:greeter', model: null },
      directory: workspace,
      systemPrompt:
        'You are a greeting assistant. Never use tools, read files or access the network.',
      prompt: 'Say hello in one short sentence. Do not use tools or read any files.',
      history: '',
      sessionContext: 'empty-workspace',
      plugins: [],
      tools: [],
      access: { readOnly: true, scope: [], allowedHostTools: [] },
      tooling: {
        sessionId: 'harmless-smoke',
        settings: { builtins: [], permissions: {} },
        enabled: false,
      },
    }
    let streamed = false
    let completedMessage: string | undefined
    const reply = await runtime.invoke(request, {
      signal: AbortSignal.timeout(120_000),
      authorize: async () => ({
        kind: 'reject',
        feedback: 'This greeting test does not authorize any tools.',
      }),
      onEvent: (event) => {
        if (event.type === 'delta' && event.content) streamed = true
        if (event.type === 'message') completedMessage = event.content
      },
    })
    if (!streamed || !reply.content.trim() || reply.messages.at(-1)?.content !== completedMessage)
      throw new Error('The runtime did not produce a consistent streamed and complete reply.')
    console.log(`Streamed reply: ${reply.content}`)
    const complete = await runtime.invoke(
      { ...request, prompt: 'Say hello again in one short sentence.' },
      {
        signal: AbortSignal.timeout(120_000),
        authorize: async () => ({
          kind: 'reject',
          feedback: 'This greeting test does not authorize any tools.',
        }),
      },
    )
    if (!complete.content.trim() || !complete.messages.length)
      throw new Error('The runtime returned no complete reply without a stream consumer.')
    console.log(`Complete reply: ${complete.content}`)
  } finally {
    try {
      await runtime.stop()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}

smoke().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
