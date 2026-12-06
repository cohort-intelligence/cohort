import { afterEach, describe, expect, it, vi } from 'vitest'
import { memberFixture } from '../../support/renderer'
import { OperationRegistry } from '../../../src/main/agents/operations'

const member = memberFixture('agent', 'specialist')
const signal = () => new AbortController().signal
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function setup() {
  const dependencies = {
    requireOpen: vi.fn(),
    storageError: vi.fn((): string | null => null),
    runtimeChanged: vi.fn(),
  }
  return { registry: new OperationRegistry(dependencies), dependencies }
}
afterEach(() => vi.restoreAllMocks())

describe('operation and member ownership', () => {
  it('reserves immediately and rolls back only rejected admission', () => {
    const { registry } = setup()
    const first = registry.createOwned('project', 'topic', member, 'user', 'discussion')
    expect(registry.agentRuns()).toMatchObject([{ runId: null, memberId: 'agent', owner: 'user' }])
    expect(() =>
      registry.createOwned('project', 'other', member, 'coordinator', 'delegation'),
    ).toThrow('busy')
    expect([...registry.values()]).toEqual([first])
    registry.createOwned('other-project', 'topic', member, 'user', 'discussion')
    expect(registry.agentRuns()).toHaveLength(2)
  })

  it('keeps acquisition time stable and accepts only active invocation activity', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    const { registry, dependencies } = setup()
    const operation = registry.createOwned('project', 'topic', member, 'coordinator', 'delegation')
    now.mockReturnValue(200)
    expect(registry.observeActivity(operation.id, member.id, 'not-started')).toBe(false)
    registry.beginRun(operation, member, 'run', 'meeting')
    expect(registry.observeActivity(operation.id, member.id, 'run')).toBe(true)
    expect(registry.agentRuns()[0]).toMatchObject({
      runId: 'run',
      startedAt: 100,
      lastActivityAt: 200,
      phase: 'meeting',
    })
    expect(registry.agentRuns()[0]).not.toHaveProperty('operationId')
    dependencies.runtimeChanged.mockClear()
    expect(registry.observeActivity(operation.id, 'other', 'run')).toBe(false)
    expect(registry.observeActivity(operation.id, member.id, 'old')).toBe(false)
    operation.controller.abort()
    expect(registry.observeActivity(operation.id, member.id, 'run')).toBe(false)
    expect(dependencies.runtimeChanged).not.toHaveBeenCalled()
  })

  it('retains draining leases and rejects concurrent or late releases', () => {
    const { registry } = setup()
    const operation = registry.createOwned('project', 'topic', member, 'coordinator', 'delegation')
    registry.beginRun(operation, member, 'one', 'delegation')
    expect(() => registry.beginRun(operation, member, 'two', 'meeting')).toThrow('busy')
    registry.releaseAgent(operation, member.id, 'old')
    expect(registry.hasAgent('project', member.id)).toBe(true)
    registry.releaseAgent(operation, member.id, 'one')
    registry.beginRun(operation, member, 'two', 'meeting')
    operation.controller.abort()
    registry.remove(operation.id)
    registry.releaseAgent(operation, member.id, 'one')
    expect(registry.hasAgent('project', member.id)).toBe(true)
    registry.releaseAgent(operation, member.id, 'two')
    expect(registry.agentRuns()).toEqual([])
  })

  it('admits independent conversations but blocks storage failures before mutation', () => {
    const { registry, dependencies } = setup()
    registry.create('project', 'one')
    registry.create('project', 'two')
    dependencies.storageError.mockReturnValue('Unable to persist')
    expect(() => registry.create('project', 'three')).toThrow('Unable to persist')
    expect(registry.size).toBe(2)
    dependencies.requireOpen.mockImplementation(() => {
      throw new Error('Closing')
    })
    expect(() => registry.create('project', 'four')).toThrow('Closing')
  })
})

describe('selected workspace execution mutex', () => {
  it('serializes members in the same directory while allowing reentrant member tools', async () => {
    const { registry } = setup()
    const held = deferred()
    const entered = deferred()
    const events: string[] = []
    const first = registry.withWorkspace('Q:\\project', 'first', signal(), async () => {
      events.push('first')
      await registry.withWorkspace('Q:\\project', 'first', signal(), async () => {
        events.push('nested')
      })
      entered.resolve()
      await held.promise
      events.push('released')
    })
    await entered.promise
    const second = registry.withWorkspace('Q:\\project', 'second', signal(), async () => {
      events.push('second')
    })
    await Promise.resolve()
    expect(events).toEqual(['first', 'nested'])
    held.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['first', 'nested', 'released', 'second'])
  })

  it('cancels a queued writer without unblocking another writer prematurely', async () => {
    const { registry } = setup()
    const held = deferred()
    const entered = deferred()
    const first = registry.withWorkspace('Q:\\project', 'first', signal(), async () => {
      entered.resolve()
      await held.promise
    })
    await entered.promise
    const stopped = new AbortController()
    const work = vi.fn(async () => {})
    const cancelled = registry.withWorkspace('Q:\\project', 'cancelled', stopped.signal, work)
    const rejection = expect(cancelled).rejects.toThrow('Stopped by the user.')
    stopped.abort()
    await rejection
    const third = registry.withWorkspace('Q:\\project', 'third', signal(), work)
    await Promise.resolve()
    expect(work).not.toHaveBeenCalled()
    held.resolve()
    await Promise.all([first, third])
    expect(work).toHaveBeenCalledOnce()
  })

  it('releases after failure and does not serialize different directories', async () => {
    const { registry } = setup()
    const gate = deferred()
    const entered = deferred()
    const first = registry.withWorkspace('Q:\\first', 'first', signal(), async () => {
      entered.resolve()
      await gate.promise
    })
    await entered.promise
    await registry.withWorkspace('Q:\\second', 'second', signal(), async () => {})
    gate.resolve()
    await first
    await expect(
      registry.withWorkspace('Q:\\first', 'failing', signal(), async () => {
        throw new Error('Write failed')
      }),
    ).rejects.toThrow('Write failed')
    await expect(
      registry.withWorkspace('Q:\\first', 'next', signal(), async () => 'ok'),
    ).resolves.toBe('ok')
  })
})
