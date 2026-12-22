import { CopilotAdapter } from './adapters/copilot/adapter'
import { ClaudeAdapter } from './adapters/claude/adapter'
import { CodexAdapter } from './adapters/codex/adapter'
import { CursorAdapter } from './adapters/cursor/adapter'
import { CursorAccount } from './adapters/cursor/account'
import { GeminiAdapter } from './adapters/gemini/adapter'
import { InvocationHarness } from './invocation-harness'
import type { Harness } from './interfaces/invocation'
import type { AgentRuntime } from './runtime/interfaces/runtime'
import { join } from 'node:path'
import { ToolServices } from '../tools/services'
import { StoragePaths } from '../storage/paths'
import { ToolAgentRuntime } from '../tools/agent-runtime'
import { ProviderStore, type ResolvedProvider } from '../providers/store'
import { RoutedAgentRuntime } from './routed-runtime'
import { AgentExecutable } from './agent-executable'
import { ModelAccounts } from '../providers/model-accounts'
import { CopilotAccount } from './adapters/copilot/account'
import { ClaudeAccount } from './adapters/claude/account'
import { CodexAccount } from './adapters/codex/account'
import { GeminiAccount } from './adapters/gemini/account'
import { CopilotConnection } from './adapters/copilot/client'
import { withGeminiClient } from './adapters/gemini/client'
import { geminiCatalogue, initializeGemini, newGeminiSession } from './adapters/gemini/session'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import type { ModelAccountStatus } from '../../shared/model-connections'
import { EndpointModelProvider } from '../providers/endpoint-model-provider'
import { connectionSchema, errorMessage } from '../../shared/contracts'
import { providerRedactionSecrets, redactToolText, withRedactionSecrets } from '../tools/redaction'

export async function inspectCustomProvider(
  directory: string,
  resolved: ResolvedProvider,
  signal: AbortSignal,
): Promise<ModelAccountStatus> {
  const { provider, apiKey, environment } = resolved
  const secrets = providerRedactionSecrets(apiKey, environment)
  return withRedactionSecrets(secrets, async () => {
    try {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      let status: ModelAccountStatus
      if (provider.type === 'cursor-api') {
        if (!apiKey) throw new Error('Set CURSOR_API_KEY for this connection.')
        status = await new CursorAccount(join(directory, 'cursor')).inspect(
          apiKey,
          bounded,
          environment,
        )
      } else if (provider.type === 'gemini-api') {
        if (!apiKey) throw new Error('Set GEMINI_API_KEY for this connection.')
        status = await withGeminiClient(
          join(directory, 'gemini'),
          bounded,
          async (client, cwd) => {
            const { images } = await initializeGemini(client, true)
            const session = await newGeminiSession(client, cwd)
            return {
              status: 'ready',
              authenticated: true,
              error: null,
              models: geminiCatalogue(session, images).choices.map(({ model }) => model),
            }
          },
          false,
          { baseUrl: provider.baseUrl, apiKey, environment },
        )
      } else if (provider.type === 'copilot-token') {
        if (!apiKey) throw new Error('Set COPILOT_GITHUB_TOKEN for this connection.')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        const scratch = await mkdtemp(join(directory, 'copilot-catalog-'))
        const connection = new CopilotConnection(scratch, true, environment, apiKey)
        try {
          status = await connection.connect(bounded)
        } finally {
          try {
            await connection.stop()
          } finally {
            await rm(scratch, { recursive: true, force: true, maxRetries: 2 })
          }
        }
      } else status = await new EndpointModelProvider(resolved).check(bounded)
      const hasSecret = (text: string) => secrets.some((value) => text.includes(value))
      const models = status.models
        .filter(({ id }) => !hasSecret(id))
        .map((model) => ({
          ...model,
          name: redactToolText(model.name),
          aliases: model.aliases?.filter((alias) => !hasSecret(alias)),
        }))
      return connectionSchema.parse({
        ...status,
        error: status.error ? redactToolText(status.error) : null,
        modelsError: status.modelsError ? redactToolText(status.modelsError) : status.modelsError,
        models,
      })
    } catch (error) {
      throw new Error(redactToolText(errorMessage(error)))
    }
  })
}

export function createModelAccounts(directory: string, changed: () => void): ModelAccounts {
  const paths = new StoragePaths(directory)
  return new ModelAccounts(
    {
      copilot: new CopilotAccount(paths.modelAccount('copilot')),
      'claude-code': new ClaudeAccount(paths.modelAccount('claude-code')),
      codex: new CodexAccount(paths.modelAccount('codex')),
      gemini: new GeminiAccount(join(directory, 'gemini')),
      cursor: new CursorAccount(join(directory, 'cursor')),
    },
    changed,
  )
}

export function createAgentRuntime(
  directory: string,
  tools = new ToolServices(directory),
  providers = new ProviderStore(join(directory, 'providers')),
): AgentRuntime {
  const paths = new StoragePaths(directory)
  return new AgentExecutable(
    new RoutedAgentRuntime(
      {
        copilot: new CopilotAdapter(join(directory, 'copilot'), paths.modelAccount('copilot')),
        'claude-code': new ClaudeAdapter(
          join(directory, 'claude'),
          {},
          paths.modelAccount('claude-code'),
        ),
        codex: new CodexAdapter(join(directory, 'codex'), {}, paths.modelAccount('codex')),
        gemini: new GeminiAdapter(join(directory, 'gemini')),
        cursor: new CursorAdapter(join(directory, 'cursor')),
      },
      providers,
      (runtime) => new ToolAgentRuntime(runtime, tools),
    ),
  )
}

export function createAgentHarness(
  directory: string,
  tools?: ToolServices,
  providers?: ProviderStore,
): Harness {
  return new InvocationHarness(createAgentRuntime(directory, tools, providers))
}
