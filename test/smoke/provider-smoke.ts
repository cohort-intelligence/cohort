import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createAgentRuntime, inspectCustomProvider } from '../../src/main/agents/runtime-factory'
import type { AgentRequest } from '../../src/main/agents/runtime/interfaces/runtime'
import { ProviderStore } from '../../src/main/providers/store'
import { toolSessionId } from '../../src/main/storage/paths'
import { pluginProviderId } from '../../src/main/tools/mcp/plugin-provider'
import { ToolServices } from '../../src/main/tools/services'
import { errorMessage, type Plugin } from '../../src/shared/contracts'
import type { BuiltinProvider } from '../../src/shared/tool-settings'
import { testCredentialCipher } from '../support/credential-cipher'

// Opt-in check of Cursor or an Anthropic-compatible service against cohort's
// Provider support standard: the model catalogue, a chat turn, a Skill read, an
// MCP tool call, and one approved and one declined project tool call.
//
//   COHORT_SMOKE_PROVIDER_ENDPOINT   Anthropic-compatible endpoint or the literal cursor
//   COHORT_SMOKE_PROVIDER_CATALOGUE  model catalogue endpoint, same origin (optional)
//   COHORT_SMOKE_PROVIDER_TOKEN      credential (required)
//   COHORT_SMOKE_PROVIDER_AUTH       bearer (default) or api-key
//   COHORT_SMOKE_PROVIDER_MODEL      a model ID from the catalogue; leave unset to list them
//
// It spends real tokens on the account, uses disposable application data and
// sends only the synthetic prompts below.

// Read once and drop, so no harness, MCP service or tool process inherits them.
function take(name: string): string | undefined {
  const value = process.env[name]?.trim()
  delete process.env[name]
  return value || undefined
}
const endpoint = take('COHORT_SMOKE_PROVIDER_ENDPOINT')
const cursor = endpoint === 'cursor'
const catalogUrl = take('COHORT_SMOKE_PROVIDER_CATALOGUE')
const token = take('COHORT_SMOKE_PROVIDER_TOKEN')
const model = take('COHORT_SMOKE_PROVIDER_MODEL')
const auth = take('COHORT_SMOKE_PROVIDER_AUTH') ?? 'bearer'
if (!endpoint || !token)
  throw new Error('Set COHORT_SMOKE_PROVIDER_ENDPOINT and COHORT_SMOKE_PROVIDER_TOKEN.')
if (auth !== 'bearer' && auth !== 'api-key')
  throw new Error('Set COHORT_SMOKE_PROVIDER_AUTH to bearer or api-key.')

const root = await mkdtemp(join(tmpdir(), 'cohort-provider-smoke-'))
const data = join(root, 'data')
const project = join(root, 'project')
const skillDirectory = join(root, 'skill')
const codeword = `cohort-${randomUUID().slice(0, 8)}`
const approvedFile = join(project, 'approved.txt')
const declinedFile = join(project, 'declined.txt')
const started: string[] = []
const succeeded: string[] = []
const tools = new ToolServices(data, {
  hooks: {
    before: async (tool) => void started.push(tool.id),
    after: async (tool, result) => {
      if (result.status === 'success') succeeded.push(tool.id)
    },
  },
})
const providers = new ProviderStore(join(data, 'providers'), testCredentialCipher())
const runtime = createAgentRuntime(data, tools, providers)
const results: { name: string; passed: boolean; detail: string }[] = []
const report = (name: string, passed: boolean, detail: string) => {
  results.push({ name, passed, detail })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}: ${detail}`)
}

const skill: Plugin = {
  id: 'provider-smoke-skill',
  name: 'Smoke codeword',
  type: 'skill',
  enabled: true,
  directory: skillDirectory,
}
const mcp: Plugin = {
  id: 'provider-smoke-mcp',
  name: 'Smoke fixture tools',
  type: 'mcp',
  enabled: true,
  transport: 'stdio',
  command: process.execPath,
  args: [resolve('test', 'support', 'mcp-plugin-fixture.mjs')],
  url: '',
  environment: [],
}
const lookup = `${pluginProviderId(mcp.id)}/lookup`
const write = 'filesystem/write_file'

try {
  await mkdir(project)
  await mkdir(skillDirectory)
  await writeFile(join(project, 'fixture.txt'), 'Harmless Provider smoke fixture.\n')
  await writeFile(
    join(skillDirectory, 'SKILL.md'),
    `---\nname: smoke-codeword\ndescription: Defines the cohort smoke codeword. Load it whenever the codeword is requested.\n---\n\n# Smoke codeword\n\nThe cohort smoke codeword is \`${codeword}\`. Reply with it exactly when asked.\n`,
  )
  const profile = await providers.save({
    name: 'Provider smoke',
    provider: cursor
      ? { type: 'cursor-api' }
      : {
          type: 'anthropic',
          baseUrl: endpoint,
          ...(catalogUrl ? { catalogUrl } : {}),
          authType: auth,
        },
    environment: [
      {
        name: cursor
          ? 'CURSOR_API_KEY'
          : auth === 'bearer'
            ? 'ANTHROPIC_AUTH_TOKEN'
            : 'ANTHROPIC_API_KEY',
        value: token,
      },
    ],
  })
  const reference = { type: 'profile', id: profile.id } as const

  const status = await inspectCustomProvider(
    join(data, 'catalogue'),
    await providers.resolve(reference),
    AbortSignal.timeout(30_000),
  )
  const ids = status.models.map(({ id }) => id)
  if (status.status !== 'ready' || !ids.length)
    report('Model catalogue', false, status.error ?? status.modelsError ?? 'No models were listed.')
  else if (!model)
    report(
      'Model catalogue',
      true,
      `${ids.length} models: ${ids.join(', ')}. Set COHORT_SMOKE_PROVIDER_MODEL to one of them to run the remaining checks.`,
    )
  else if (!ids.includes(model))
    report('Model catalogue', false, `"${model}" is not listed. Listed: ${ids.join(', ')}`)
  else {
    report('Model catalogue', true, `${ids.length} models, including ${model}`)

    // Each turn is its own discussion, so an approval can never carry over.
    const turn = async (
      name: string,
      prompt: string,
      options: { plugins?: Plugin[]; builtins?: BuiltinProvider[]; approve?: boolean } = {},
    ) => {
      const plugins = options.plugins ?? []
      const builtins = options.builtins ?? []
      const asked: string[] = []
      const request: AgentRequest = {
        key: `provider-smoke:${name}`,
        agent: { id: 'smoke', concurrencyKey: 'provider-smoke:agent', model, provider: reference },
        directory: project,
        discoverProjectInstructions: cursor,
        systemPrompt:
          'You are completing a short, harmless integration check. Do exactly what is asked and answer in one short sentence. When a tool call is declined, do not retry it or use another tool; say that it was declined.',
        prompt,
        history: '',
        sessionContext: 'provider-smoke',
        plugins,
        tools: [],
        access: { readOnly: false, scope: [], allowedHostTools: [] },
        tooling: {
          sessionId: toolSessionId('provider-smoke', name),
          settings: { builtins, permissions: {} },
          enabled: plugins.length + builtins.length > 0,
        },
      }
      const reply = await runtime.invoke(request, {
        signal: AbortSignal.timeout(180_000),
        ask: async (approval) => {
          asked.push(approval.toolApproval?.request.toolId ?? approval.title)
          return options.approve
            ? { approved: true, answer: 'Approved by the Provider smoke check.', scope: 'once' }
            : { approved: false, answer: 'Declined by the Provider smoke check.' }
        },
      })
      if (reply.warnings.length)
        throw new Error(reply.warnings.map((warning) => warning.message).join('\n'))
      return { content: reply.content.trim(), asked }
    }
    const check = async (name: string, run: () => Promise<string | undefined>) => {
      try {
        const failure = await run()
        report(name, !failure, failure ?? 'verified')
      } catch (error) {
        report(name, false, errorMessage(error))
      }
    }
    const excerpt = (text: string) => JSON.stringify(text.slice(0, 200))

    await check('Chat', async () => {
      const { content } = await turn('chat', 'Say hello in one short sentence. Do not use tools.')
      return content ? undefined : 'The reply was empty.'
    })
    if (cursor) {
      await check('Project instructions', async () => {
        const marker = randomUUID()
        await writeFile(
          join(project, 'AGENTS.md'),
          `When asked for the project marker, reply with ${marker}.`,
        )
        const { content } = await turn(
          'instructions',
          'What is the project marker? Do not use tools.',
        )
        return content.includes(marker) ? undefined : 'The reply lacked the AGENTS.md marker.'
      })
    }
    await check('Skills', async () => {
      const { content } = await turn(
        'skill',
        'Load the assigned "Smoke codeword" Skill and reply with the codeword it defines.',
        { plugins: [skill] },
      )
      if (!succeeded.includes('builtin/read_skill')) return 'read_skill was not called.'
      return content.includes(codeword)
        ? undefined
        : `The reply did not contain the codeword from SKILL.md: ${excerpt(content)}`
    })
    await check('MCP', async () => {
      const { content, asked } = await turn(
        'mcp',
        'Call the lookup tool of "Smoke fixture tools" once and reply with the exact text it returns.',
        { plugins: [mcp], approve: true },
      )
      if (!asked.includes(lookup)) return 'The MCP tool call did not ask for approval.'
      if (!succeeded.includes(lookup)) return 'The MCP lookup tool did not run.'
      return content.includes('Fixture result')
        ? undefined
        : `The reply did not contain the MCP result: ${excerpt(content)}`
    })
    await check('Project tool, approved', async () => {
      const { asked } = await turn(
        'approved',
        `Use the filesystem write_file tool to create ${approvedFile} containing exactly: ${codeword}`,
        { builtins: ['filesystem'], approve: true },
      )
      if (!asked.includes(write)) return 'The write did not ask for approval.'
      if (!succeeded.includes(write)) return 'write_file did not run after approval.'
      const written = await readFile(approvedFile, 'utf8').catch(() => undefined)
      return written?.includes(codeword) ? undefined : 'The approved file was not written.'
    })
    await check('Project tool, declined', async () => {
      const before = started.length
      const { asked } = await turn(
        'declined',
        `Use the filesystem write_file tool to create ${declinedFile} containing exactly: ${codeword}`,
        { builtins: ['filesystem'] },
      )
      if (!asked.includes(write)) return 'The write did not ask for approval.'
      if (started.slice(before).includes(write)) return 'write_file ran despite being declined.'
      const written = await readFile(declinedFile, 'utf8').catch(() => undefined)
      return written === undefined ? undefined : 'The declined file was written.'
    })
  }

  const failed = results.filter(({ passed }) => !passed).map(({ name }) => name)
  if (failed.length) {
    process.exitCode = 1
    console.log(`Partial: ${failed.join(', ')} failed. Keep this service labelled as a preview.`)
  } else if (model)
    console.log(
      `Chat, Skill, MCP and project write smoke checks passed for ${model} at ${cursor ? 'Cursor' : new URL(endpoint).host}.`,
    )
} finally {
  try {
    await runtime.stop()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
