import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { version as clientVersion } from '../../../../../package.json'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import type { ModelAccountStatus, ModelLoginHint } from '../../../../shared/model-connections'
import { untilAborted } from '../../runtime/cancellation'
import { runtimeEnvironment } from '../../runtime/environment'
import { InterruptedRun } from '../../runtime/errors'
import { CodexClient, type CodexClientOptions, type CodexSession } from './client'
import { codexModels } from './models'
import { codexAccountConfiguration, codexConfigOverrides, codexEnvironment } from './provider'

const accountSchema = z.object({
  account: z.object({ type: z.string() }).nullable(),
  requiresOpenaiAuth: z.boolean(),
})
const loginSchema = z.object({
  type: z.literal('chatgpt'),
  loginId: z.string().min(1),
  authUrl: z.string().url(),
})
const completedSchema = z.object({
  loginId: z.string().nullable(),
  success: z.boolean(),
  error: z.string().nullable(),
})

export async function readCodexAccount(client: CodexSession): Promise<ModelAccountStatus> {
  const result = accountSchema.parse(await client.request('account/read', { refreshToken: false }))
  if (!result.requiresOpenaiAuth)
    throw new Error('Codex did not select the native OpenAI account provider.')
  if (result.account && result.account.type !== 'chatgpt')
    throw new Error(
      'Codex is not signed in with ChatGPT. Choose a BYOK Provider or sign in to ChatGPT.',
    )
  return {
    status: result.account ? 'ready' : 'disconnected',
    authenticated: result.account !== null,
    error: null,
    models: [],
  }
}

export async function nativeCodexThreadConfiguration(
  client: CodexSession,
  provider: string,
  directory: string,
  instructions: string,
) {
  const { config } = z
    .object({
      config: z.object({
        mcp_servers: z.record(z.string(), z.unknown()),
        plugins: z.record(z.string(), z.unknown()),
      }),
    })
    .parse(await client.request('config/read', { includeLayers: false }))
  const disabled = (entries: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(entries).map((name) => [name, { enabled: false }]))
  const modelInstructions = join(directory, 'model-instructions.txt')
  const compactInstructions = join(directory, 'compact-instructions.txt')
  await Promise.all([
    writeFile(modelInstructions, instructions, { mode: 0o600 }),
    writeFile(
      compactInstructions,
      'Summarize only this cohort-managed conversation. Do not read native files or memories.',
      { mode: 0o600 },
    ),
  ])
  return {
    ...codexAccountConfiguration(provider),
    model_instructions_file: modelInstructions,
    experimental_compact_prompt_file: compactInstructions,
    notify: [],
    mcp_servers: disabled(config.mcp_servers),
    plugins: disabled(config.plugins),
  }
}

export class CodexAccount extends ModelProviderAdapter {
  constructor(
    private readonly directory: string,
    private readonly environment = runtimeEnvironment,
    private readonly createClient: (options: CodexClientOptions) => CodexSession = (options) =>
      new CodexClient(options),
  ) {
    super()
  }

  private async useClient<T>(
    signal: AbortSignal,
    work: (client: CodexSession) => Promise<T>,
  ): Promise<T> {
    const env = codexEnvironment(this.directory, this.environment())
    await mkdir(env.TMPDIR!, { recursive: true, mode: 0o700 })
    if (signal.aborted) throw new InterruptedRun()
    const client = this.createClient({
      cwd: this.directory,
      env,
      configOverrides: codexConfigOverrides(codexAccountConfiguration()),
    })
    const pending = (async () => {
      z.object({ userAgent: z.string() }).parse(
        await client.request('initialize', {
          clientInfo: { name: 'cohort-desktop', version: clientVersion },
          capabilities: { experimentalApi: true, requestAttestation: false },
        }),
      )
      await client.notify('initialized', {})
      return work(client)
    })()
    try {
      return await untilAborted(() => pending, signal)
    } finally {
      const [closed] = await Promise.allSettled([client.close(), pending])
      if (closed.status === 'rejected') throw closed.reason
    }
  }

  private async read(client: CodexSession, signal: AbortSignal): Promise<ModelAccountStatus> {
    const account = await readCodexAccount(client)
    return account.authenticated
      ? {
          ...account,
          ...(await this.catalog(signal, () =>
            codexModels(client, {
              home: this.directory,
              env: codexEnvironment(this.directory, this.environment()),
              signal,
            }),
          )),
        }
      : account
  }

  protected readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    return this.useClient(signal, (client) => this.read(client, signal))
  }

  logout(signal: AbortSignal): Promise<ModelAccountStatus> {
    return this.useClient(signal, async (client) => {
      const current = await readCodexAccount(client)
      if (!current.authenticated) return current
      z.object({})
        .strict()
        .parse(await client.request('account/logout', undefined))
      const status = await readCodexAccount(client)
      if (status.authenticated)
        throw new Error('Codex is still signed in to cohort. Retry sign-out.')
      return status
    })
  }

  login(
    signal: AbortSignal,
    hint: (value: ModelLoginHint) => void,
    openUrl: (url: string) => Promise<void>,
  ): Promise<ModelAccountStatus> {
    return this.useClient(signal, async (client) => {
      const login = loginSchema.parse(
        await client.request('account/login/start', { type: 'chatgpt' }),
      )
      hint({ url: login.authUrl })
      await openUrl(login.authUrl)
      while (!signal.aborted) {
        const message = await client.next()
        if (message.method !== 'account/login/completed') continue
        const completed = completedSchema.parse(message.params)
        if (completed.loginId !== login.loginId) continue
        if (!completed.success) throw new Error('Codex sign-in failed. Retry in your browser.')
        const status = await this.read(client, signal)
        if (!status.authenticated)
          throw new Error('Codex sign-in did not produce an authenticated ChatGPT account.')
        return status
      }
      throw new Error('Codex sign-in ended before completion.')
    })
  }
}
