import {
  initialModelConnections,
  modelLoginHintSchema,
  type ModelAccountStatus,
  type ModelConnection,
} from '../../shared/model-connections'
import {
  MODEL_PROVIDER,
  nativeModelProviderKindSchema,
  type NativeModelProviderKind,
} from '../../shared/model-provider'
import { CONNECTION_STATUS } from '../../shared/runtime-values'
import { connectionSchema } from '../../shared/contracts/runtime'
import { InterruptedRun } from '../agents/runtime/errors'
import { sanitizeProviderError, type ModelProviderAdapter } from './model-provider'

export type ModelAccountAdapter = Pick<ModelProviderAdapter, 'check' | 'logout' | 'login'>

export function modelLoginUrl(provider: NativeModelProviderKind, value: string): string {
  const hosts: Record<NativeModelProviderKind, string[]> = {
    copilot: ['github.com'],
    codex: ['auth.openai.com'],
    'claude-code': ['claude.ai', 'console.anthropic.com'],
    gemini: ['accounts.google.com'],
    cursor: ['cursor.com'],
  }
  if (!URL.canParse(value)) throw new Error('The model provider returned an invalid sign-in URL.')
  const url = new URL(value)
  if (
    value.length > 4096 ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !hosts[provider].includes(url.hostname)
  )
    throw new Error('The model provider returned an untrusted sign-in URL.')
  return url.href
}

function accountError(error: unknown): string {
  return sanitizeProviderError(error, {
    urlPlaceholder: '[sign-in URL]',
    bearerReplacement: 'Bearer [redacted]',
  })
}

export class ModelAccounts {
  private connections = initialModelConnections()
  private readonly pending = new Map<
    NativeModelProviderKind,
    {
      controller: AbortController
      promise: Promise<void>
      operation: 'check' | 'login' | 'logout'
    }
  >()
  private closed = false
  private readonly cleanupFailures: string[] = []

  constructor(
    private readonly adapters: Record<NativeModelProviderKind, ModelAccountAdapter>,
    private readonly changed: () => void,
  ) {}

  snapshot(): ModelConnection[] {
    return structuredClone(this.connections)
  }

  update(provider: NativeModelProviderKind, status: ModelAccountStatus, notify = true): void {
    const parsed = connectionSchema.parse(status)
    this.connections = this.connections.map((entry) =>
      entry.provider === provider ? { ...entry, ...parsed, signingIn: false, login: null } : entry,
    )
    if (!this.closed && notify) this.changed()
  }

  async check(selected?: NativeModelProviderKind): Promise<void> {
    if (this.closed) throw new Error('Model connections are shutting down.')
    await Promise.all(
      Object.keys(this.adapters).map((source) => {
        if (this.closed) return undefined
        const provider = nativeModelProviderKindSchema.parse(source)
        if (selected && provider !== selected) return undefined
        const existing = this.pending.get(provider)
        if (existing) return existing.operation === 'check' ? existing.promise : undefined
        return this.run(provider, 'check')
      }),
    )
  }

  startLogin(provider: NativeModelProviderKind, openUrl: (url: string) => Promise<void>): void {
    if (this.closed) throw new Error('Model connections are shutting down.')
    if (this.pending.has(provider))
      throw new Error('This model connection already has an active account operation.')
    void this.run(provider, 'login', openUrl)
  }

  logout(provider: NativeModelProviderKind): Promise<void> {
    if (this.closed) throw new Error('Model connections are shutting down.')
    if (this.pending.has(provider))
      throw new Error('This model connection already has an active account operation.')
    return this.run(provider, 'logout')
  }

  async cancelLogin(provider: NativeModelProviderKind): Promise<void> {
    const pending = this.pending.get(provider)
    if (!pending || pending.operation !== 'login') return
    pending.controller.abort()
    await pending.promise
  }

  private run(
    provider: NativeModelProviderKind,
    operation: 'check' | 'login' | 'logout',
    openUrl?: (url: string) => Promise<void>,
  ): Promise<void> {
    const controller = new AbortController()
    const signingIn = operation === 'login'
    const previous = this.connections.find((entry) => entry.provider === provider)!
    const browserSignIn = signingIn && provider !== MODEL_PROVIDER.copilot
    const timeout = AbortSignal.timeout(browserSignIn ? 10 * 60_000 : 15_000)
    const signal = AbortSignal.any([controller.signal, timeout])
    this.connections = this.connections.map((entry) =>
      entry.provider === provider
        ? {
            ...entry,
            status: CONNECTION_STATUS.connecting,
            authenticated: false,
            error: null,
            modelsError: null,
            signingIn,
            login: null,
          }
        : entry,
    )
    const promise = Promise.resolve().then(async () => {
      try {
        if (signal.aborted) throw new InterruptedRun()
        const adapter = this.adapters[provider]
        const status =
          operation === 'login'
            ? await adapter.login(
                signal,
                (value) => {
                  if (signal.aborted) return
                  const login = modelLoginHintSchema.parse(value)
                  if (login.url) login.url = modelLoginUrl(provider, login.url)
                  this.connections = this.connections.map((entry) =>
                    entry.provider === provider ? { ...entry, login } : entry,
                  )
                  if (!this.closed) this.changed()
                },
                async (url) => {
                  if (!openUrl) throw new Error('No browser opener is available for model sign-in.')
                  await openUrl(modelLoginUrl(provider, url))
                },
              )
            : operation === 'logout'
              ? await adapter.logout(signal)
              : await adapter.check(signal)
        if (signal.aborted) throw new InterruptedRun()
        if (operation === 'logout' && (status.authenticated || status.status !== 'disconnected'))
          throw new Error('The model provider is still signed in to cohort. Retry sign-out.')
        this.update(provider, status)
      } catch (error) {
        const cancelled = error instanceof InterruptedRun && controller.signal.aborted
        if (signal.aborted && !(error instanceof InterruptedRun))
          this.cleanupFailures.push(accountError(error))
        const message = cancelled
          ? operation === 'logout'
            ? 'Sign-out was interrupted. Check the account before retrying.'
            : null
          : timeout.aborted && error instanceof InterruptedRun
            ? 'The model connection timed out. Retry the account operation.'
            : accountError(error)
        this.update(provider, {
          status:
            cancelled && operation !== 'logout'
              ? CONNECTION_STATUS.disconnected
              : CONNECTION_STATUS.error,
          authenticated: operation === 'logout' && previous.authenticated,
          models: operation === 'logout' ? previous.models : [],
          error: message,
        })
        if (operation === 'logout') throw new Error(message ?? 'Sign-out did not complete.')
      } finally {
        this.pending.delete(provider)
      }
    })
    this.pending.set(provider, { controller, promise, operation })
    this.changed()
    return promise
  }

  async stop(): Promise<void> {
    this.closed = true
    for (const pending of this.pending.values()) pending.controller.abort()
    await Promise.allSettled([...this.pending.values()].map((pending) => pending.promise))
    this.connections = this.connections.map((entry) =>
      entry.status === CONNECTION_STATUS.error
        ? entry
        : {
            ...entry,
            status: CONNECTION_STATUS.disconnected,
            authenticated: false,
            signingIn: false,
            login: null,
          },
    )
    if (this.cleanupFailures.length)
      throw new Error(`Model account shutdown failed: ${this.cleanupFailures.join('\n')}`)
  }
}
