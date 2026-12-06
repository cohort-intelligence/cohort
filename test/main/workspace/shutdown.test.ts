import { describe, expect, it, vi } from 'vitest'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { deferred, fixture, idle, approval } from './controller-fixture'

describe('WorkspaceController shutdown', () => {
  it('retries a failed shutdown without losing discussions or reusing its rejected promise', async () => {
    const f = await fixture()
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Retain this conversation when closing.',
    })
    await idle(f.controller)
    const before = f.controller.snapshot().discussions[0]!
    let attempts = 0
    f.harness.stopBehavior = async () => {
      if (++attempts === 1) throw new Error('runtime could not stop')
    }
    const first = f.controller.shutdown()
    expect(f.controller.shutdown()).toBe(first)
    await expect(first).rejects.toThrow('Shutdown failed: runtime could not stop')
    expect(f.controller.snapshot().connection).toMatchObject({
      status: 'error',
      error: 'Shutdown failed: runtime could not stop',
    })
    const retry = f.controller.shutdown()
    expect(retry).not.toBe(first)
    await expect(retry).resolves.toBeUndefined()
    expect(attempts).toBe(2)
    expect(f.harness.stopped).toBe(true)
    expect(f.controller.snapshot().connection).toMatchObject({
      status: 'disconnected',
      error: null,
    })
    const restored = (await new WorkspaceStore(f.directory).load()).discussions[0]!
    expect(restored).toMatchObject({
      id: before.id,
      title: before.title,
      status: 'idle',
    })
    expect(restored.messages).toEqual(before.messages)
    expect(f.controller.shutdown()).toBe(retry)
  })

  it('awaits approval cancellation, owned runs, and harness shutdown', async () => {
    const f = await fixture()
    const runGate = deferred()
    const harnessStop = deferred()
    let declined = false
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      declined = !(await callbacks.ask({ title: 'Pending permission', detail: '' })).approved
      await runGate.promise
    }
    f.harness.stopBehavior = () => harnessStop.promise
    await f.controller.command({ type: 'send', discussionId: f.discussionId, content: 'Start' })
    await approval(f.controller)
    let finished = false
    const shutdown = f.controller.shutdown().then(() => {
      finished = true
    })
    try {
      await vi.waitFor(() => expect(declined).toBe(true))
      expect(finished).toBe(false)
      expect(f.controller.snapshot().approvals).toEqual([])
      runGate.resolve()
      await vi.waitFor(() => expect(f.controller.hasActiveWork()).toBe(false), {
        timeout: 20_000,
      })
      expect(finished).toBe(false)
    } finally {
      runGate.resolve()
      harnessStop.resolve()
      await shutdown
    }
    expect(finished).toBe(true)
    expect(f.harness.stopped).toBe(true)
    expect(f.controller.snapshot().discussions[0]!.status).toBe('idle')
  })
})
