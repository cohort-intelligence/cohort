import { describe, expect, it, vi } from 'vitest'
import {
  ActiveRunTracker,
  emitBlockedPlugins,
  formatReplayPrompt,
  MAX_REPLAY_CHARACTERS,
} from '../../../../src/main/agents/runtime/run-tracker'
import type { AgentEvent } from '../../../../src/main/agents/runtime/interfaces/events'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('ActiveRunTracker', () => {
  it('guards duplicate conversation keys and concurrency keys and allows re-entry after release', () => {
    const tracker = new ActiveRunTracker<{ id: string }>('Runtime is shutting down.')
    tracker.register('conv-1', 'member-1', { id: 'run-1' })
    expect(tracker.size).toBe(1)
    expect(tracker.get('conv-1')).toEqual({ id: 'run-1' })
    expect([...tracker.keys()]).toEqual(['conv-1'])

    expect(() => tracker.register('conv-1', 'member-2', { id: 'run-2' })).toThrow(
      'This conversation already has an active turn.',
    )
    expect(() => tracker.register('conv-2', 'member-1', { id: 'run-2' })).toThrow(
      'This Agent already has an active invocation.',
    )

    tracker.release('unknown')
    expect(tracker.size).toBe(1)

    tracker.release('conv-1')
    expect(tracker.size).toBe(0)
    expect(tracker.get('conv-1')).toBeUndefined()

    tracker.register('conv-1', 'member-1', { id: 'run-3' })
    expect(tracker.get('conv-1')).toEqual({ id: 'run-3' })
  })

  it('deduplicates concurrent stop calls, blocks new work while stopping, and aggregates failures', async () => {
    const tracker = new ActiveRunTracker<string>('Custom runtime is shutting down.')
    tracker.register('a', 'member-a', 'run-a')
    tracker.register('b', 'member-b', 'run-b')

    const gate = deferred()
    const abortRun = vi.fn(async (key: string) => {
      await gate.promise
      tracker.release(key)
      if (key === 'a') throw new Error('abort-a failed')
    })
    const afterAbort = vi.fn(async () => {
      throw new Error('cleanup failed')
    })

    const stopping = tracker.stop(abortRun, afterAbort)
    expect(tracker.stop(abortRun, afterAbort)).toBe(stopping)
    expect(() => tracker.assertIdle()).toThrow('Custom runtime is shutting down.')
    expect(() => tracker.register('c', 'member-c', 'run-c')).toThrow(
      'Custom runtime is shutting down.',
    )

    gate.resolve()
    await expect(stopping).rejects.toThrow('abort-a failed\ncleanup failed')
    expect(abortRun).toHaveBeenCalledTimes(2)
    expect(afterAbort).toHaveBeenCalledOnce()

    // Tracker resets stopping state after stop settles.
    expect(() => tracker.assertIdle()).not.toThrow()
    tracker.register('c', 'member-c', 'run-c')
    expect(tracker.size).toBe(1)
  })
})

describe('formatReplayPrompt', () => {
  it('prepends history only when non-empty and enabled', () => {
    expect(MAX_REPLAY_CHARACTERS).toBe(96_000)
    expect(formatReplayPrompt('User: hi', 'Follow up')).toBe(
      'Earlier messages in this discussion:\nUser: hi\n\nFollow up',
    )
    expect(formatReplayPrompt('User: hi', 'Follow up', false)).toBe('Follow up')
    expect(formatReplayPrompt('', 'First turn')).toBe('First turn')
  })
})

describe('emitBlockedPlugins', () => {
  it('records each warning on the collector and emits a denied activity event', () => {
    const warnings: { pluginId: string; message: string }[] = []
    const events: AgentEvent[] = []
    emitBlockedPlugins(
      [
        { pluginId: 'mcp-1', message: 'Disabled in read-only mode.' },
        { pluginId: 'mcp-2', message: 'Policy blocked.' },
      ],
      { warn: (warning) => warnings.push(warning) },
      (event) => events.push(event),
    )

    expect(warnings).toEqual([
      { pluginId: 'mcp-1', message: 'Disabled in read-only mode.' },
      { pluginId: 'mcp-2', message: 'Policy blocked.' },
    ])
    expect(events).toEqual([
      {
        type: 'activity',
        id: 'plugin:mcp-1',
        label: 'Plugin unavailable',
        detail: 'Disabled in read-only mode.',
        status: 'denied',
      },
      {
        type: 'activity',
        id: 'plugin:mcp-2',
        label: 'Plugin unavailable',
        detail: 'Policy blocked.',
        status: 'denied',
      },
    ])
  })
})
