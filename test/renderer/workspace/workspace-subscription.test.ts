import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../../../src/shared/contracts'
import { snapshotFixture } from '../../support/renderer'
import { subscribeWorkspace } from '../../../src/renderer/workspace/useWorkspaceSession'

describe('workspace snapshot subscription', () => {
  it('subscribes before bootstrap and never overwrites a received snapshot with its late response', async () => {
    const initial = snapshotFixture()
    const received = { ...initial, activeProjectId: 'new-project' }
    let listener!: (snapshot: WorkspaceSnapshot) => void
    let resolve!: (snapshot: WorkspaceSnapshot) => void
    const bootstrap = new Promise<WorkspaceSnapshot>((settle) => {
      resolve = settle
    })
    const unsubscribe = vi.fn()
    const bridge = {
      subscribe: vi.fn((next: typeof listener) => {
        listener = next
        return unsubscribe
      }),
      bootstrap: vi.fn(() => {
        expect(listener).toBeTypeOf('function')
        return bootstrap
      }),
    }
    const update = vi.fn()
    const report = vi.fn()
    const cleanup = subscribeWorkspace(bridge, update, report)
    listener(received)
    resolve(initial)
    await bootstrap
    expect(update.mock.calls).toEqual([[received]])
    expect(report).not.toHaveBeenCalled()
    expect(cleanup).toBe(unsubscribe)
    cleanup()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('uses the bootstrap response when no snapshot event arrived', async () => {
    const initial = snapshotFixture()
    const update = vi.fn()
    const bootstrap = Promise.resolve(initial)
    subscribeWorkspace({ subscribe: () => () => {}, bootstrap: () => bootstrap }, update, vi.fn())
    await bootstrap
    expect(update).toHaveBeenCalledExactlyOnceWith(initial)
  })

  it('retains bootstrap error reporting even when an event has already arrived', async () => {
    const report = vi.fn()
    const initial = snapshotFixture()
    const update = vi.fn()
    const bridge = {
      subscribe: (listener: (snapshot: WorkspaceSnapshot) => void) => {
        listener(initial)
        return () => {}
      },
      bootstrap: () => Promise.reject(new Error('Bootstrap failed')),
    }
    subscribeWorkspace(bridge, update, report)
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('Bootstrap failed'))
    expect(update).toHaveBeenCalledExactlyOnceWith(initial)
  })
})
