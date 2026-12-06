import { describe, expect, it, vi } from 'vitest'
import { OperationRegistry } from '../../../src/main/agents/operations'
import { ApprovalBroker } from '../../../src/main/approvals/approval-broker'

function setup() {
  const registry = new OperationRegistry({
    requireOpen: () => {},
    storageError: () => null,
  })
  const operation = registry.create('project', 'topic')
  const publish = vi.fn()
  const active = vi.fn((id: string) => registry.has(id))
  return { operation, publish, active, broker: new ApprovalBroker(active, publish) }
}

describe('approval ownership', () => {
  it('attributes actual requests and valid responses, not release/cleanup, to the precise run', async () => {
    const { active, operation } = setup()
    const activity = vi.fn()
    const publish = vi.fn(() => expect(activity).toHaveBeenCalled())
    const broker = new ApprovalBroker(active, publish, activity)
    const pending = broker.ask(operation, 'run', 'agent', { title: 'Permission', detail: '' })
    expect(activity).toHaveBeenLastCalledWith(operation.id, 'agent', 'run')
    broker.respond(broker.snapshot()[0]!.id, false, '')
    await pending
    expect(activity).toHaveBeenCalledTimes(2)
    const cancelled = broker.ask(operation, 'other-run', 'agent', { title: 'Question', detail: '' })
    broker.release(operation.id, 'other-run')
    await cancelled
    expect(activity).toHaveBeenCalledTimes(3)
    broker.shutdown()
    expect(activity).toHaveBeenCalledTimes(3)
  })

  it('publishes pending approval and removes it before resolving a response', async () => {
    const { broker, operation, publish } = setup()
    const answer = broker.ask(operation, 'run', 'agent', {
      title: 'Continue?',
      detail: '',
      choices: ['yes'],
    })
    expect(broker.snapshot()[0]).toMatchObject({
      projectId: 'project',
      discussionId: 'topic',
      runId: 'run',
      memberId: 'agent',
      kind: 'question',
      choices: ['yes'],
      allowFreeform: false,
    })
    expect(publish).toHaveBeenCalledOnce()
    const observed = answer.then((response) => ({ response, pending: broker.snapshot() }))
    const approvalId = broker.snapshot()[0]!.id
    await expect(broker.respond(approvalId, true, 'other')).rejects.toThrow(
      'Choose one of the offered answers.',
    )
    expect(broker.size).toBe(1)
    broker.respond(approvalId, true, 'yes')
    expect(broker.size).toBe(0)
    expect(await observed).toEqual({ response: { approved: true, answer: 'yes' }, pending: [] })
    expect(publish).toHaveBeenCalledTimes(2)
    await expect(broker.respond(approvalId, true, 'yes')).rejects.toThrow(
      'This approval is no longer pending.',
    )
  })

  it('releases only the requested run and preserves operation-wide cancellation publication', async () => {
    const { broker, operation, publish } = setup()
    const first = broker.ask(operation, 'first-run', 'agent-one', { title: 'Edit', detail: '' })
    const second = broker.ask(operation, 'second-run', 'agent-two', {
      title: 'Question',
      detail: '',
      allowFreeform: true,
    })
    broker.release('other-operation')
    expect(broker.size).toBe(2)
    broker.release(operation.id, 'first-run')
    expect(await first).toEqual({ approved: false, answer: 'The operation was stopped or ended.' })
    expect(broker.snapshot()).toMatchObject([{ memberId: 'agent-two', kind: 'question' }])
    broker.release(operation.id)
    expect(await second).toEqual({ approved: false, answer: 'The operation was stopped or ended.' })
    expect(broker.size).toBe(0)
    expect(publish).toHaveBeenCalledTimes(5)
  })

  it('refuses stopped or inactive owners without publishing new approvals', async () => {
    const { broker, operation, active, publish } = setup()
    active.mockReturnValue(false)
    expect(await broker.ask(operation, 'run', 'agent', { title: 'Edit', detail: '' })).toEqual({
      approved: false,
      answer: 'The operation has stopped.',
    })
    active.mockReturnValue(true)
    operation.controller.abort()
    expect(await broker.ask(operation, 'run', 'agent', { title: 'Edit', detail: '' })).toEqual({
      approved: false,
      answer: 'The operation has stopped.',
    })
    expect(broker.size).toBe(0)
    expect(publish).not.toHaveBeenCalled()
  })

  it('preserves explicit permission kind, denial answers, and shutdown without extra publication', async () => {
    const { broker, operation, publish } = setup()
    const denied = broker.ask(
      operation,
      'run',
      'agent',
      { title: 'Decision', detail: '', choices: ['yes'] },
      'permission',
    )
    expect(broker.snapshot()[0]!.kind).toBe('permission')
    broker.respond(broker.snapshot()[0]!.id, false, 'no')
    expect(await denied).toEqual({ approved: false, answer: 'no' })
    const stopped = broker.ask(operation, 'run', 'agent', { title: 'Edit', detail: '' })
    const publications = publish.mock.calls.length
    broker.shutdown()
    expect(await stopped).toEqual({ approved: false, answer: 'The workspace shut down.' })
    expect(broker.size).toBe(0)
    expect(publish).toHaveBeenCalledTimes(publications)
  })

  it('records each decision once, after validation and before resuming the owner', async () => {
    const { active, operation } = setup()
    const settled = vi.fn()
    const broker = new ApprovalBroker(active, vi.fn(), undefined, settled)
    const response = broker.ask(operation, 'run', 'agent', {
      title: 'Choose',
      detail: 'An explicit question',
      choices: ['yes'],
    })
    const request = broker.snapshot()[0]!
    await expect(broker.respond(request.id, true, 'invalid')).rejects.toThrow(/offered/)
    expect(settled).not.toHaveBeenCalled()
    const resumed = response.then(() => expect(settled).toHaveBeenCalledOnce())
    broker.respond(request.id, true, 'yes')
    await resumed
    expect(settled).toHaveBeenLastCalledWith(request, 'approved', 'yes')
    broker.release(operation.id)
    broker.shutdown()
    expect(settled).toHaveBeenCalledOnce()

    const denied = broker.ask(operation, 'denied-run', 'agent', {
      title: 'Edit',
      detail: 'feature.ts',
    })
    const denial = broker.snapshot()[0]!
    broker.respond(denial.id, false, '')
    await denied
    expect(settled).toHaveBeenLastCalledWith(denial, 'denied', '')
  })

  it('records cancellation only for the released requests and drains shutdown requests', async () => {
    const { active, operation } = setup()
    const settled = vi.fn()
    const broker = new ApprovalBroker(active, vi.fn(), undefined, settled)
    const first = broker.ask(operation, 'first', 'agent', { title: 'First', detail: '' })
    const second = broker.ask(operation, 'second', 'other', { title: 'Second', detail: '' })
    const [firstRequest, secondRequest] = broker.snapshot()
    broker.release(operation.id, 'first')
    await first
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      firstRequest,
      'cancelled',
      'The operation was stopped or ended.',
    )
    broker.shutdown()
    await second
    expect(settled).toHaveBeenLastCalledWith(secondRequest, 'cancelled', 'The workspace shut down.')
    broker.shutdown()
    expect(settled).toHaveBeenCalledTimes(2)
  })
})
