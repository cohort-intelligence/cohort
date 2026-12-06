import { errorMessage } from '../../../shared/contracts'
import type { AgentEvent } from './interfaces/events'

export const MAX_REPLAY_CHARACTERS = 96_000

export function formatReplayPrompt(history: string, prompt: string, includeHistory = true): string {
  return [
    includeHistory && history ? `Earlier messages in this discussion:\n${history}` : '',
    prompt,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function emitBlockedPlugins(
  warnings: readonly { pluginId: string; message: string }[],
  collector: { warn(warning: { pluginId: string; message: string }): void },
  emit: (event: AgentEvent) => void,
): void {
  for (const warning of warnings) {
    collector.warn(warning)
    emit({
      type: 'activity',
      id: `plugin:${warning.pluginId}`,
      label: 'Plugin unavailable',
      detail: warning.message,
      status: 'denied',
    })
  }
}

export class ActiveRunTracker<TRun> {
  private readonly active = new Map<string, { run: TRun; concurrencyKey: string }>()
  private readonly members = new Set<string>()
  private stopping: Promise<void> | undefined

  constructor(private readonly shutdownMessage: string) {}

  assertIdle(): void {
    if (this.stopping) throw new Error(this.shutdownMessage)
  }

  get size(): number {
    return this.active.size
  }

  keys(): IterableIterator<string> {
    return this.active.keys()
  }

  get(key: string): TRun | undefined {
    return this.active.get(key)?.run
  }

  register(key: string, concurrencyKey: string, run: TRun): void {
    this.assertIdle()
    if (this.active.has(key)) throw new Error('This conversation already has an active turn.')
    if (this.members.has(concurrencyKey))
      throw new Error('This Agent already has an active invocation.')
    this.active.set(key, { run, concurrencyKey })
    this.members.add(concurrencyKey)
  }

  release(key: string): void {
    const entry = this.active.get(key)
    if (!entry) return
    this.active.delete(key)
    this.members.delete(entry.concurrencyKey)
  }

  stop(
    abortRun: (key: string) => Promise<void>,
    afterAbort?: (failures: string[]) => Promise<void> | void,
  ): Promise<void> {
    this.stopping ??= this.finishStop(abortRun, afterAbort).finally(() => {
      this.stopping = undefined
    })
    return this.stopping
  }

  private async finishStop(
    abortRun: (key: string) => Promise<void>,
    afterAbort?: (failures: string[]) => Promise<void> | void,
  ): Promise<void> {
    const settled = await Promise.allSettled([...this.active.keys()].map((key) => abortRun(key)))
    const failures = settled
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => errorMessage(result.reason))
    if (afterAbort) {
      try {
        await afterAbort(failures)
      } catch (error) {
        failures.push(errorMessage(error))
      }
    }
    if (failures.length) throw new Error(failures.join('\n'))
  }
}
