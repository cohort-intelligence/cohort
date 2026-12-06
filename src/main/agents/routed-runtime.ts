import { errorMessage } from '../../shared/contracts'
import { providerRuntime } from '../../shared/provider-runtime'
import {
  COPILOT_PROVIDER,
  MODEL_PROVIDER,
  modelProviderSchema,
  type ModelProvider,
  type NativeModelProviderKind,
} from '../../shared/model-provider'
import { HARNESS_KIND, type HarnessKind } from '../../shared/team-values'
import { InterruptedRun } from './runtime/errors'
import type { AgentResult } from './runtime/interfaces/events'
import type { AgentRequest, AgentRunOptions, AgentRuntime } from './runtime/interfaces/runtime'
import { CredentialEvents } from './runtime/credential-events'
import { untilAborted } from './runtime/cancellation'
import { ActiveRunTracker } from './runtime/run-tracker'
import { providerRedactionSecrets, withRedactionSecrets } from '../tools/redaction'
import type { ResolvedProvider } from '../providers/store'

export interface ProviderResolver {
  resolve(provider: ModelProvider): Promise<ResolvedProvider>
}

export class RoutedAgentRuntime implements AgentRuntime {
  readonly kind = 'provider-router'
  private readonly runtime: AgentRuntime
  private readonly runs = new ActiveRunTracker<{
    controller: AbortController
    runtime?: AgentRuntime
    done: Promise<void>
    release(): void
  }>('Agent runtime is shutting down.')
  private readonly routes = new Map<string, { id: string; generation: number }>()
  private readonly lifecycleSecrets = new Set<string>()

  constructor(
    private readonly runtimes: Record<HarnessKind, AgentRuntime>,
    private readonly providers: ProviderResolver,
    wrap: (runtime: AgentRuntime) => AgentRuntime = (runtime) => runtime,
  ) {
    this.runtime = wrap({
      kind: this.kind,
      connect: () => this.runtimes[HARNESS_KIND.copilot].connect(),
      invoke: (request, options) => {
        const runtime = this.runs.get(request.key)?.runtime
        if (!runtime) throw new Error('The Provider runtime has not been resolved.')
        return runtime.invoke(request, options)
      },
      abort: async (key) => {
        await this.runs.get(key)?.runtime?.abort(key)
      },
      stop: async () => {
        const settled = await Promise.allSettled(
          Object.values(this.runtimes).map((runtime) => runtime.stop()),
        )
        const failures = settled
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => errorMessage(result.reason))
        if (failures.length) throw new Error(failures.join('\n'))
      },
    })
  }

  connect() {
    return this.runtime.connect()
  }

  async resetAccount(provider: NativeModelProviderKind): Promise<void> {
    this.runs.assertIdle()
    if (this.runs.size) throw new Error('Stop active Agent work before signing out.')
    // Other native Harnesses reread credentials in each per-invocation process.
    if (provider !== MODEL_PROVIDER.copilot) return
    const runtime = this.runtimes[HARNESS_KIND.copilot]
    if (!runtime.resetAccount)
      throw new Error('The Copilot runtime cannot reset cached native account credentials.')
    await runtime.resetAccount(provider)
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    if (options.signal?.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    let finish!: () => void
    const active: {
      controller: AbortController
      runtime?: AgentRuntime
      done: Promise<void>
      release(): void
    } = {
      controller,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      release: () => options.releaseApprovals?.(),
    }
    this.runs.register(request.key, request.agent.concurrencyKey, active)
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal
    let secrets: string[] = []
    const redact = (value: string) =>
      secrets.reduce((text, secret) => text.replaceAll(secret, '[redacted]'), value)
    try {
      const resolved = await untilAborted(
        () =>
          this.providers.resolve(
            modelProviderSchema.parse(request.agent.provider ?? COPILOT_PROVIDER),
          ),
        signal,
      )
      const { provider, apiKey, environment } = resolved
      const id = resolved.id ?? provider.type
      const harness = providerRuntime(provider)
      if (signal.aborted) throw new InterruptedRun()
      const previous = this.routes.get(request.key)
      const generation = (previous?.generation ?? 0) + (previous && previous.id !== id ? 1 : 0)
      this.routes.set(request.key, { id, generation })
      active.runtime = this.runtimes[harness]
      secrets = providerRedactionSecrets(apiKey, environment)
      for (const secret of secrets) this.lifecycleSecrets.add(secret)
      const result = await withRedactionSecrets(secrets, async () => {
        const events = new CredentialEvents(secrets, (event) => options.onEvent?.(event))
        const ask = options.ask
        try {
          return await this.runtime.invoke(
            {
              ...request,
              agent: { ...request.agent, provider, providerId: resolved.id, environment, apiKey },
              sessionContext: JSON.stringify([request.sessionContext, generation]),
            },
            {
              ...options,
              signal,
              onEvent: (event) => {
                if (!signal.aborted) events.append(event)
              },
              onBufferedOutput: undefined,
              ask: ask
                ? (prompt) =>
                    ask({
                      ...prompt,
                      title: redact(prompt.title),
                      detail: redact(prompt.detail),
                      choices: prompt.choices?.map(redact),
                    })
                : undefined,
            },
          )
        } finally {
          const buffered = events.finish()
          if (options.onBufferedOutput) options.onBufferedOutput(buffered)
          else for (const event of buffered) options.onEvent?.(event)
        }
      })
      if (signal.aborted) throw new InterruptedRun()
      return {
        content: redact(result.content),
        messages: result.messages.map((message) => ({
          ...message,
          id: redact(message.id),
          content: redact(message.content),
        })),
        reasoning: result.reasoning.map((message) => ({
          ...message,
          id: redact(message.id),
          content: redact(message.content),
        })),
        warnings: result.warnings.map((warning) => ({
          ...warning,
          pluginId: redact(warning.pluginId),
          message: redact(warning.message),
        })),
      }
    } catch (error) {
      if (signal.aborted) throw new InterruptedRun()
      const message = errorMessage(error)
      const safeMessage = this.redactLifecycle(redact(message))
      if (safeMessage !== message) throw new Error(safeMessage)
      throw error
    } finally {
      options.releaseApprovals?.()
      this.runs.release(request.key)
      finish()
    }
  }

  async abort(key: string): Promise<void> {
    const active = this.runs.get(key)
    if (!active) return
    active.controller.abort()
    active.release()
    try {
      await this.runtime.abort(key)
    } catch (error) {
      const message = errorMessage(error)
      const safeMessage = this.redactLifecycle(message)
      if (safeMessage !== message) throw new Error(safeMessage)
      throw error
    } finally {
      await active.done
    }
  }

  stop(): Promise<void> {
    return this.runs.stop(
      (key) => this.abort(key),
      async (failures) => {
        try {
          await this.runtime.stop()
        } catch (error) {
          failures.push(errorMessage(error))
        }
        for (let index = 0; index < failures.length; index++) {
          failures[index] = this.redactLifecycle(failures[index]!)
        }
        if (!failures.length) {
          this.routes.clear()
          this.lifecycleSecrets.clear()
        }
      },
    )
  }

  private redactLifecycle(value: string): string {
    for (const secret of this.lifecycleSecrets) value = value.replaceAll(secret, '[redacted]')
    return value
  }
}
