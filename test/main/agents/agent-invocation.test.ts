import { afterEach, describe, expect, it, vi } from 'vitest'
import { activitySchema } from '../../../src/shared/contracts'
import type { Message, Project, TeamMember, WorkspaceSnapshot } from '../../../src/shared/contracts'
import { conversationTimeline } from '../../../src/shared/conversation-timeline'
import type { ModelProvider } from '../../../src/shared/model-provider'
import { defaultTeam } from '../../../src/shared/team'
import { ApprovalBroker } from '../../../src/main/approvals/approval-broker'
import { emptyState } from '../../../src/main/workspace/store'
import { AgentInvocation } from '../../../src/main/agents/agent-invocation'
import {
  conversationKey,
  memberHistory,
  message,
  messagePrefix,
} from '../../../src/main/agents/invocation-history'
import type { Harness, RunCallbacks } from '../../../src/main/agents/interfaces/invocation'
import { InvocationHarness } from '../../../src/main/agents/invocation-harness'
import { OperationRegistry } from '../../../src/main/agents/operations'
import { RoutedAgentRuntime } from '../../../src/main/agents/routed-runtime'
import { InterruptedRun } from '../../../src/main/agents/runtime/errors'
import type { AgentRuntime } from '../../../src/main/agents/runtime/interfaces/runtime'

type InvocationRequest = ConstructorParameters<typeof AgentInvocation>[0]
type InvocationCollaborators = ConstructorParameters<typeof AgentInvocation>[1]

afterEach(() => vi.restoreAllMocks())

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture() {
  const state = emptyState()
  const member: TeamMember = {
    id: 'agent',
    name: 'Agent',
    role: 'specialist',
    prompt: 'Inspect the approved scope.',
    model: null,
    plugins: [],
  }
  const project: Project = {
    id: 'project',
    path: 'project-directory',
    name: 'Project',
    branch: 'main',
    team: defaultTeam(),
    files: [],
    changes: [],
    scripts: {},
    codeState: null,
    scanError: null,
    lastOpenedAt: 1,
  }
  const operations = new OperationRegistry({
    requireOpen: () => {},
    storageError: () => null,
  })
  const operation = operations.createOwned(project.id, 'discussion', member, 'user', 'discussion')
  const approvals = new ApprovalBroker((id) => operations.has(id), vi.fn())
  const connection: WorkspaceSnapshot['connection'] = {
    status: 'ready',
    authenticated: true,
    error: null,
    models: [],
  }
  const harness = {
    resetAccount: vi.fn<Harness['resetAccount']>().mockResolvedValue(undefined),
    connect: vi.fn<Harness['connect']>().mockResolvedValue(connection),
    run: vi
      .fn<Harness['run']>()
      .mockImplementation(async (_context, _prompt, _tools, callbacks) => {
        callbacks.event({ type: 'message', id: 'native-id', content: 'Conclusion' })
      }),
    abort: vi.fn<Harness['abort']>().mockResolvedValue(undefined),
    stop: vi.fn<Harness['stop']>().mockResolvedValue(undefined),
  }
  const request: InvocationRequest = {
    operation,
    project,
    member,
    activities: state.activities,
    discussion: {
      id: 'discussion',
      projectId: project.id,
      title: 'Topic',
      titleSource: 'user',
      memberId: 'agent',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      contextFiles: [],
      messages: [],
      status: 'running',
      error: null,
    },
    directory: project.path,
    readOnly: true,
    history: [],
    knowledge: [],
    prompt: 'Inspect the interface.',
    messages: [],
    executions: [],
    purpose: 'discussion',
    recordInput: true,
  }
  const error = vi.fn<InvocationCollaborators['error']>()
  const changed = vi.fn<InvocationCollaborators['changed']>()
  const persist = vi.fn<InvocationCollaborators['persist']>().mockResolvedValue(undefined)
  const tools = vi.fn<InvocationCollaborators['tools']>().mockReturnValue([])
  const inspect = vi.fn<InvocationCollaborators['inspect']>().mockResolvedValue({
    id: 'code-state',
    head: 'head',
    capturedAt: 1,
    fileCount: 1,
  })
  const collaborators: InvocationCollaborators = {
    harness,
    operations,
    approvals,
    inspect,
    error,
    changed,
    persist,
    tools,
    coordinatorId: () => 'coordinator',
    checkStopped: (current) => {
      if (current.controller.signal.aborted) throw new InterruptedRun()
    },
    connect: async () => ({
      ...state,
      approvals: [],
      storageError: null,
      connection: await harness.connect(),
    }),
    track: (promise) => promise,
  }
  const invocation = (overrides: Partial<InvocationRequest> = {}) =>
    new AgentInvocation({ ...request, ...overrides }, collaborators)
  return {
    request,
    harness,
    operations,
    approvals,
    error,
    changed,
    persist,
    tools,
    inspect,
    invocation,
  }
}

describe('Agent activity timing', () => {
  it('does not force Copilot authentication before the Codex Provider compatibility check', async () => {
    const f = fixture()
    f.request.member.provider = { type: 'codex' }
    f.harness.run.mockRejectedValueOnce(new Error('Codex requires a Responses Provider.'))
    await expect(f.invocation().run()).rejects.toThrow('Responses Provider')
    expect(f.harness.connect).not.toHaveBeenCalled()
  })

  it('preserves tool details alongside completion and cleanup times', async () => {
    const f = fixture()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({
        type: 'activity',
        id: 'read',
        label: 'Read',
        detail: '',
        toolArguments: '{"path":"feature.ts"}',
        toolAuthorization: 'allow_all',
        status: 'running',
      })
      clock.mockReturnValue(3_000)
      callbacks.event({
        type: 'activity',
        id: 'read',
        label: '',
        detail: '',
        toolResult: 'File contents',
        status: 'complete',
      })
      callbacks.event({
        type: 'activity',
        id: 'unfinished',
        label: 'Search',
        detail: '',
        toolArguments: '{"query":"feature"}',
        status: 'running',
      })
      clock.mockReturnValue(5_000)
    })
    await f.invocation().run()
    expect(f.request.activities.map((activity) => activitySchema.parse(activity))).toMatchObject([
      {
        label: 'Read',
        toolArguments: '{"path":"feature.ts"}',
        toolResult: 'File contents',
        toolAuthorization: 'allow_all',
        status: 'complete',
        createdAt: 1_000,
        completedAt: 3_000,
      },
      {
        label: 'Search',
        detail: 'The run ended before this activity completed.',
        toolArguments: '{"query":"feature"}',
        status: 'failed',
        createdAt: 3_000,
        completedAt: 5_000,
      },
    ])
  })
})

describe('Agent usage accounting', () => {
  it('adds reported increments to the execution record without publishing a snapshot for them', async () => {
    const f = fixture()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'usage', usage: { inputTokens: 900, outputTokens: 40 } })
      callbacks.event({
        type: 'usage',
        usage: {
          inputTokens: 1_200,
          outputTokens: 60,
          cachedInputTokens: 800,
          reasoningTokens: 20,
          costUsd: 0.02,
        },
      })
      expect(f.changed).not.toHaveBeenCalled()
      expect(f.request.messages.filter((item) => item.role === 'assistant')).toEqual([])
      callbacks.event({ type: 'message', id: 'answer', content: 'Done' })
      clock.mockReturnValue(4_500)
    })
    let persisted: unknown
    f.persist.mockImplementation(async () => {
      persisted = structuredClone(f.request.executions[0])
    })
    expect(await f.invocation().run()).toBe('Done')
    const expected = {
      status: 'complete',
      startedAt: 1_000,
      completedAt: 4_500,
      usage: {
        inputTokens: 2_100,
        outputTokens: 100,
        cachedInputTokens: 800,
        reasoningTokens: 20,
        costUsd: 0.02,
      },
    }
    expect(f.request.executions[0]).toMatchObject(expected)
    expect(persisted).toMatchObject(expected)
    expect(f.request.activities).toEqual([])
  })

  it('keeps the usage of a failed run and leaves runs without reports unmarked', async () => {
    const f = fixture()
    f.harness.run.mockImplementationOnce(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'usage', usage: { inputTokens: 500, outputTokens: 5 } })
      callbacks.event({ type: 'error', message: 'Provider failed' })
    })
    await expect(f.invocation().run()).rejects.toThrow('Provider failed')
    expect(await f.invocation().run()).toBe('Conclusion')
    expect(f.request.executions).toMatchObject([
      { status: 'failed', usage: { inputTokens: 500, outputTokens: 5 } },
      { status: 'complete' },
    ])
    expect(f.request.executions[1]).not.toHaveProperty('usage')
  })
})

describe('Agent conversation identity', () => {
  it('separates discussions, members, phases and meeting rounds while keeping discussion sessions stable', () => {
    const first = conversationKey('project', 'discussion', 'agent', 'discussion')
    expect(conversationKey('project', 'discussion', 'agent', 'discussion')).toBe(first)
    expect(conversationKey('project', 'other-discussion', 'agent', 'discussion')).not.toBe(first)
    expect(conversationKey('project', 'discussion', 'other-agent', 'discussion')).not.toBe(first)
    expect(conversationKey('project', 'discussion', 'agent', 'delegation')).not.toBe(first)
    expect(conversationKey('project', 'discussion', 'agent', 'meeting', 'round-1')).not.toBe(
      conversationKey('project', 'discussion', 'agent', 'meeting', 'round-2'),
    )
    expect(messagePrefix(first)).toMatch(/^context:[a-f0-9]{32}$/)
  })

  it('replays only the exact context and consumed messages without aliasing stored history', () => {
    const key = conversationKey('project', 'discussion', 'agent', 'discussion')
    const contextual = {
      ...message('agent', 'assistant', 'Observed evidence'),
      id: `${messagePrefix(key)}:run:answer`,
    }
    const messages: Message[] = [
      contextual,
      { ...contextual, id: `${messagePrefix(key)}:input:pending`, role: 'user', queued: true },
      { ...contextual, id: `${messagePrefix(key)}:run:thought`, kind: 'reasoning' },
      { ...contextual, id: 'context:other:run:answer' },
      message('agent', 'assistant', 'Untagged message'),
    ]
    const history = memberHistory(messages, 'agent', key)
    expect(history).toEqual([contextual])
    history[0]!.content = 'Changed clone'
    expect(contextual.content).toBe('Observed evidence')
  })
})

describe('Agent invocation lifecycle', () => {
  it('observes metadata-only SDK activity without creating messages or accepting finished callbacks', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    const f = fixture()
    let saved!: RunCallbacks
    const gate = deferred()
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      saved = callbacks
      await gate.promise
    })
    const running = f.invocation({ recordInput: false }).run()
    await vi.waitFor(() => expect(saved).toBeDefined())
    expect(f.operations.agentRuns()[0]).toMatchObject({ startedAt: 100 })
    now.mockReturnValue(200)
    saved.event({ type: 'runtime_activity' })
    expect(f.operations.agentRuns()[0]).toMatchObject({ startedAt: 100, lastActivityAt: 200 })
    expect(f.request.messages).toEqual([])
    expect(f.request.activities).toEqual([])
    expect(f.changed).not.toHaveBeenCalled()
    now.mockReturnValue(300)
    saved.event({ type: 'delta', id: 'answer', content: 'Observed output' })
    expect(f.operations.agentRuns()[0]).toMatchObject({ startedAt: 100, lastActivityAt: 300 })
    gate.resolve()
    await running
    const finishedMessages = structuredClone(f.request.messages)
    saved.event({ type: 'runtime_activity' })
    saved.event({ type: 'message', id: 'late', content: 'Must be ignored' })
    expect(f.operations.agentRuns()).toEqual([])
    expect(f.request.messages).toEqual(finishedMessages)
  })

  it('streams reasoning separately, preserves event order and returns only actual answers', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(100)
    const f = fixture()
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'reasoning_delta', id: 'same-id', content: 'Inspect ' })
      callbacks.event({ type: 'reasoning_delta', id: 'same-id', content: 'the source.' })
      expect(f.request.messages.at(-1)).toMatchObject({
        kind: 'reasoning',
        content: 'Inspect the source.',
        status: 'streaming',
        createdAt: 100,
      })
      callbacks.event({
        type: 'activity',
        id: 'same-id',
        label: 'view',
        detail: 'feature.ts',
        status: 'running',
      })
      callbacks.event({ type: 'delta', id: 'same-id', content: 'Partial answer' })
      callbacks.event({
        type: 'reasoning',
        id: 'same-id',
        content: 'Display-only thought: COHORT_DELIVERY_VERDICT: blocked',
      })
      callbacks.event({
        type: 'reasoning_delta',
        id: 'second-thought',
        content: 'Another display-only thought',
      })
      callbacks.event({ type: 'reasoning', id: 'second-thought', content: '' })
      expect(f.request.messages.at(-1)).toMatchObject({
        content: 'Another display-only thought',
        status: 'complete',
      })
      callbacks.event({ type: 'message', id: 'same-id', content: 'Final answer' })
      callbacks.event({
        type: 'activity',
        id: 'same-id',
        label: '',
        detail: '',
        status: 'complete',
      })
    })
    expect(await f.invocation().run()).toBe('Final answer')
    expect(f.request.messages).toHaveLength(4)
    expect(f.request.messages.map((item) => item.sequence)).toEqual([1, 2, 4, 5])
    expect(new Set(f.request.messages.map((item) => item.id)).size).toBe(4)
    expect(f.request.messages.every((item) => item.status === 'complete')).toBe(true)
    expect(f.request.activities).toMatchObject([
      { sequence: 3, createdAt: 100, status: 'complete' },
    ])
    expect(
      conversationTimeline(f.request.messages, f.request.activities).map((entry) =>
        entry.kind === 'activity' ? 'tool' : (entry.item.kind ?? entry.item.role),
      ),
    ).toEqual(['user', 'reasoning', 'tool', 'assistant', 'reasoning'])
    const key = f.harness.run.mock.calls[0]![0].key
    expect(memberHistory(f.request.messages, 'agent', key).map((item) => item.content)).toEqual([
      'Inspect the interface.',
      'Final answer',
    ])
    expect(await f.invocation().run()).toBe('Final answer')
    expect(f.request.messages).toHaveLength(8)
    expect(new Set(f.request.messages.map((item) => item.id)).size).toBe(8)
  })

  it.each(['interrupted', 'error'] as const)(
    'retains unfinished reasoning with %s status when an invocation ends',
    async (status) => {
      const f = fixture()
      f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
        callbacks.event({ type: 'reasoning_delta', id: 'thought', content: 'Partial reasoning' })
        if (status === 'interrupted') f.request.operation.controller.abort()
        else callbacks.event({ type: 'error', message: 'SDK failed' })
      })
      await expect(f.invocation().run()).rejects.toThrow(
        status === 'interrupted' ? 'Stopped by the user.' : 'SDK failed',
      )
      expect(f.request.messages[1]).toMatchObject({
        kind: 'reasoning',
        content: 'Partial reasoning',
        status,
      })
      expect(f.operations.agentRuns()).toEqual([])
    },
  )

  it('persists attributed input before connecting and records native messages and activities without duplication', async () => {
    const f = fixture()
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'delta', id: 'native-id', content: 'Partial' })
      callbacks.event({ type: 'delta', id: 'native-id', content: ' response' })
      callbacks.event({ type: 'message', id: 'native-id', content: 'Final response' })
      callbacks.event({
        type: 'activity',
        id: 'native-id',
        label: 'Read',
        detail: 'feature.ts',
        status: 'running',
      })
      callbacks.event({
        type: 'activity',
        id: 'native-id',
        label: '',
        detail: '',
        status: 'complete',
      })
    })
    expect(await f.invocation().run()).toBe('Final response')
    const context = f.harness.run.mock.calls[0]![0]
    expect(f.persist.mock.invocationCallOrder[0]).toBeLessThan(
      f.harness.connect.mock.invocationCallOrder[0]!,
    )
    expect(f.request.messages).toMatchObject([
      {
        memberId: null,
        role: 'user',
        recipientId: 'agent',
        inputSource: 'user',
        status: 'complete',
      },
      {
        memberId: 'agent',
        role: 'assistant',
        recipientId: 'agent',
        content: 'Final response',
        status: 'complete',
      },
    ])
    expect(
      f.request.messages.every((item) => item.id.startsWith(`${messagePrefix(context.key)}:`)),
    ).toBe(true)
    expect(f.request.activities).toMatchObject([
      { label: 'Read', detail: 'feature.ts', status: 'complete' },
    ])
    expect(f.request.activities[0]!.id).toMatch(/^discussion:/)
    expect(f.operations.agentRuns()).toEqual([])
    expect(f.request.operation.keys.size).toBe(0)
    expect(f.harness.abort).not.toHaveBeenCalled()
    expect(f.persist).toHaveBeenCalledTimes(3)
    expect(f.persist.mock.invocationCallOrder[1]).toBeLessThan(
      f.harness.run.mock.invocationCallOrder[0]!,
    )
    expect(f.request.executions).toMatchObject([{ provider: { type: 'copilot' } }])
  })

  it('keeps stable discussion sessions but namespaces reused native IDs by invocation', async () => {
    const f = fixture()
    expect(await f.invocation().run()).toBe('Conclusion')
    expect(await f.invocation().run()).toBe('Conclusion')
    expect(f.harness.run.mock.calls[0]![0].key).toBe(f.harness.run.mock.calls[1]![0].key)
    expect(f.request.messages).toHaveLength(4)
    expect(new Set(f.request.messages.map((item) => item.id)).size).toBe(4)
  })

  it.each(['meeting', 'recovery'] as const)(
    'isolates %s runs with unique session keys',
    async (purpose) => {
      const f = fixture()
      await f.invocation({ purpose }).run()
      await f.invocation({ purpose }).run()
      const contexts = f.harness.run.mock.calls.map(([context]) => context)
      expect(contexts[0]!.key).not.toBe(contexts[1]!.key)
      expect(contexts[0]!.coordination).toBe(purpose === 'recovery' ? true : undefined)
    },
  )

  it('attributes Coordinator inputs without replacing the parent operation member', async () => {
    const f = fixture()
    f.operations.releaseAgent(f.request.operation, f.request.member.id)
    f.operations.reserveAgent(f.request.operation, f.request.member, 'coordinator', 'delegation')
    f.request.operation.memberId = 'coordinator'
    await f.invocation({ purpose: 'delegation' }).run()
    expect(f.harness.run.mock.calls[0]![0]).toMatchObject({
      inputSource: 'coordinator',
      senderId: 'coordinator',
    })
    expect(f.request.messages[0]).toMatchObject({
      memberId: 'coordinator',
      recipientId: 'agent',
      inputSource: 'coordinator',
    })
    expect(f.request.operation.memberId).toBe('coordinator')
  })

  it('adds Coordinator startup context only to the harness prompt and avoids recording an already stored input', async () => {
    const f = fixture()
    const member = { ...f.request.member, role: 'coordinator' as const }
    await f.invocation({ member, recordInput: false }).run()
    expect(f.harness.run.mock.calls[0]![1]).toContain(
      'Coordinator startup context:\nDiscussion title: Topic\nTitle source: user',
    )
    expect(f.request.messages).toHaveLength(1)
    expect(f.request.messages[0]!.role).toBe('assistant')
    expect(f.persist).toHaveBeenCalledTimes(2)
  })

  it('rejects authentication failures and releases the invocation without starting the harness', async () => {
    const f = fixture()
    f.harness.connect.mockResolvedValue({
      status: 'error',
      authenticated: false,
      error: 'Authentication required',
      models: [],
    })
    await expect(f.invocation().run()).rejects.toThrow('Authentication required')
    expect(f.harness.run).not.toHaveBeenCalled()
    expect(f.operations.agentRuns()).toEqual([])
    expect(f.request.operation.keys.size).toBe(0)
  })

  it.each([
    { type: 'copilot' },
    { type: 'profile', id: 'native-copilot' },
    { type: 'claude-code' },
  ] satisfies ModelProvider[])(
    'does not start a $type turn stopped while input is being persisted',
    async (provider) => {
      const f = fixture()
      const gate = deferred()
      f.request.member.provider = provider
      f.persist.mockImplementationOnce(() => gate.promise)
      const interrupted = expect(f.invocation().run()).rejects.toThrow(InterruptedRun)
      expect(f.persist).toHaveBeenCalledOnce()
      f.request.operation.controller.abort()
      gate.resolve()
      await interrupted
      expect(f.harness.run).not.toHaveBeenCalled()
      expect(f.harness.connect).not.toHaveBeenCalled()
      expect(f.operations.agentRuns()).toEqual([])
      expect(f.request.operation.keys.size).toBe(0)
      expect(f.request.operation.aborts.size).toBe(0)
      expect(f.request.messages).toMatchObject([{ role: 'user', status: 'complete' }])
    },
  )

  it('forwards cancellation that occurs while assembling the Harness call', async () => {
    const f = fixture()
    f.request.member.provider = { type: 'profile', id: 'native-copilot' }
    const backend: AgentRuntime = {
      kind: 'fixture',
      connect: f.harness.connect,
      invoke: vi.fn(async () => ({ content: '', messages: [], reasoning: [], warnings: [] })),
      abort: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    }
    const runtime = new RoutedAgentRuntime(
      {
        copilot: backend,
        'claude-code': backend,
        codex: backend,
        gemini: backend,
        cursor: backend,
      },
      { resolve: async () => ({ provider: { type: 'copilot' } }) },
    )
    const harness = new InvocationHarness(runtime)
    f.harness.run.mockImplementation((...args) => harness.run(...args))
    f.harness.abort.mockImplementation((key) => harness.abort(key))
    f.tools.mockImplementation(() => {
      f.request.operation.controller.abort()
      return []
    })
    try {
      await expect(f.invocation().run()).rejects.toThrow(InterruptedRun)
      expect(backend.invoke).not.toHaveBeenCalled()
      expect(f.harness.run.mock.calls[0]![3]).toMatchObject({
        signal: expect.objectContaining({ aborted: true }),
      })
      expect(f.operations.agentRuns()).toEqual([])
    } finally {
      await runtime.stop()
    }
  })

  it('surfaces emitted errors, marks unfinished owned output, and ignores late events and questions', async () => {
    const f = fixture()
    let callbacks!: RunCallbacks
    f.request.activities.push({
      id: 'discussion:other-run:activity',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'someone-else',
      label: 'Other work',
      detail: '',
      status: 'running',
      createdAt: 1,
    })
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, current) => {
      callbacks = current
      current.event({ type: 'delta', id: 'partial', content: 'Unfinished' })
      current.event({ type: 'message', id: 'complete', content: 'Complete message' })
      current.event({
        type: 'activity',
        id: 'activity',
        label: 'Read',
        detail: 'feature.ts',
        status: 'running',
      })
      current.event({ type: 'error', message: 'SDK failed' })
    })
    await expect(f.invocation().run()).rejects.toThrow('SDK failed')
    expect(f.error).toHaveBeenCalledWith(
      f.request.operation,
      f.request.member,
      'Agent error',
      'SDK failed',
    )
    expect(f.request.messages.slice(1).map((item) => item.status)).toEqual(['error', 'complete'])
    expect(f.request.activities.map((item) => item.status)).toEqual(['running', 'failed'])
    expect(f.request.activities[1]!.detail).toBe(
      'feature.ts\nThe run ended before this activity completed.',
    )
    const snapshot = structuredClone(f.request.messages)
    callbacks.event({ type: 'message', id: 'late', content: 'Must not persist' })
    expect(f.request.messages).toEqual(snapshot)
    expect(await callbacks.ask({ title: 'Late permission', detail: '' })).toEqual({
      approved: false,
      answer: 'The run has ended.',
    })
    expect(f.approvals.size).toBe(0)
  })

  it.each(['operation', 'parent'] as const)(
    'holds the Agent lease until the %s-cancelled run and its SDK abort settle',
    async (source) => {
      const f = fixture()
      const entered = deferred()
      const abortGate = deferred()
      const parent = new AbortController()
      f.harness.abort.mockImplementation(() => abortGate.promise)
      f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
        callbacks.event({ type: 'delta', id: 'partial', content: 'In progress' })
        const answer = callbacks.ask({ title: 'Pending decision', detail: '' })
        entered.resolve()
        expect(await answer).toMatchObject({ approved: false })
      })
      const result = expect(f.invocation({ parentSignal: parent.signal }).run()).rejects.toThrow(
        InterruptedRun,
      )
      try {
        await entered.promise
        expect(f.approvals.size).toBe(1)
        if (source === 'operation') f.request.operation.controller.abort()
        else parent.abort()
        expect(f.approvals.size).toBe(0)
        expect(f.operations.hasAgent('project', 'agent')).toBe(true)
        expect(f.harness.abort).toHaveBeenCalledOnce()
      } finally {
        abortGate.resolve()
      }
      await result
      expect(f.operations.agentRuns()).toEqual([])
      expect(f.request.messages.at(-1)!.status).toBe(
        source === 'operation' ? 'interrupted' : 'error',
      )
      expect(f.request.operation.aborts.size).toBe(0)
    },
  )

  it('releases only its own pending approvals while another Agent in the operation continues', async () => {
    const f = fixture()
    const firstEntered = deferred()
    const secondEntered = deferred()
    const firstFinished = deferred()
    const secondMember = { ...f.request.member, id: 'other-agent' }
    let firstAnswer: ReturnType<RunCallbacks['ask']> | undefined
    f.harness.run.mockImplementation(async (context, _prompt, _tools, callbacks) => {
      const answer = callbacks.ask({ title: `Permission for ${context.member.id}`, detail: '' })
      if (context.member.id === 'agent') {
        firstAnswer = answer
        firstEntered.resolve()
        await firstFinished.promise
      } else {
        secondEntered.resolve()
        expect((await answer).approved).toBe(true)
      }
    })
    const first = f.invocation().run()
    const second = f.invocation({ member: secondMember, messages: [], purpose: 'meeting' }).run()
    try {
      await firstEntered.promise
      await secondEntered.promise
      expect(f.approvals.size).toBe(2)
      firstFinished.resolve()
      await first
      expect(await firstAnswer).toMatchObject({ approved: false })
      expect(f.approvals.snapshot()).toMatchObject([{ memberId: secondMember.id }])
      expect(f.operations.hasAgent('project', secondMember.id)).toBe(true)
      const pending = f.approvals.snapshot()[0]!
      f.approvals.respond(pending.id, true, '')
      await second
      expect(f.operations.agentRuns()).toEqual([])
    } finally {
      firstFinished.resolve()
      f.approvals.release(f.request.operation.id)
      await Promise.allSettled([first, second])
    }
  })

  it('reports failed SDK aborts instead of swallowing them during cancellation', async () => {
    const f = fixture()
    const entered = deferred()
    f.harness.abort.mockRejectedValue(new Error('Abort transport failed'))
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      const answer = callbacks.ask({ title: 'Pending decision', detail: '' })
      entered.resolve()
      await answer
    })
    const result = expect(f.invocation().run()).rejects.toThrow(InterruptedRun)
    await entered.promise
    f.request.operation.controller.abort()
    await result
    expect(f.error).toHaveBeenCalledWith(
      f.request.operation,
      f.request.member,
      'Stop failed',
      'Unable to stop Agent runtime: Abort transport failed',
    )
    expect(f.operations.agentRuns()).toEqual([])
  })

  it.each([
    { source: 'operation', size: 'short' },
    { source: 'operation', size: 'long' },
    { source: 'parent', size: 'short' },
  ] as const)(
    'persists buffered $size output on $source cancellation and rejects late SDK events',
    async ({ source, size }) => {
      const f = fixture()
      const key = 'synthetic-cancelled-profile-key'
      const prefix = size === 'long' ? 'Safe output. '.repeat(80) : 'Before '
      const entered = deferred()
      const parent = new AbortController()
      let callbacks!: RunCallbacks
      let persisted: Message[] = []
      const backend: AgentRuntime = {
        kind: 'fixture',
        connect: f.harness.connect,
        invoke: vi.fn<AgentRuntime['invoke']>(async (_request, options) => {
          options?.onEvent?.({
            type: 'delta',
            id: 'partial',
            content: `${prefix}${key.slice(0, 7)}`,
          })
          options?.onEvent?.({ type: 'delta', id: 'partial', content: `${key.slice(7)} after.` })
          options?.onEvent?.({ type: 'reasoning_delta', id: 'thought', content: `Thinking ${key}` })
          expect(options?.onBufferedOutput).toBeUndefined()
          return new Promise((resolve) => {
            options?.signal?.addEventListener(
              'abort',
              () => {
                options.onEvent?.({ type: 'delta', id: 'partial', content: 'Late SDK output' })
                resolve({ content: '', messages: [], reasoning: [], warnings: [] })
              },
              { once: true },
            )
            entered.resolve()
          })
        }),
        abort: vi.fn(async () => {
          throw new Error(`Abort rejected ${key}`)
        }),
        stop: vi.fn(async () => {}),
      }
      const runtime = new RoutedAgentRuntime(
        {
          copilot: backend,
          'claude-code': backend,
          codex: backend,
          gemini: backend,
          cursor: backend,
        },
        {
          resolve: async () => ({
            provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
            apiKey: key,
          }),
        },
      )
      const harness = new InvocationHarness(runtime)
      f.harness.run.mockImplementation((...args) => {
        callbacks = args[3]
        return harness.run(...args)
      })
      f.harness.abort.mockImplementation((conversation) => harness.abort(conversation))
      f.persist.mockImplementation(async () => {
        persisted = structuredClone(f.request.messages)
      })
      const stopped = expect(f.invocation({ parentSignal: parent.signal }).run()).rejects.toThrow(
        InterruptedRun,
      )
      try {
        await entered.promise
        if (source === 'operation') f.request.operation.controller.abort()
        else parent.abort()
        await stopped
        const output = persisted.filter((item) => item.role === 'assistant')
        expect(output.map((item) => item.content)).toEqual([
          `${prefix}[redacted] after.`,
          'Thinking [redacted]',
        ])
        expect(output.map((item) => item.status)).toEqual([
          source === 'operation' ? 'interrupted' : 'error',
          source === 'operation' ? 'interrupted' : 'error',
        ])
        expect(f.error).toHaveBeenCalledWith(
          f.request.operation,
          f.request.member,
          'Stop failed',
          'Unable to stop Agent runtime: Abort rejected [redacted]',
        )
        expect(JSON.stringify([persisted, f.error.mock.calls])).not.toContain(key)
        const saved = structuredClone(f.request.messages)
        callbacks.bufferedOutput?.([{ type: 'delta', id: 'partial', content: 'Late buffer' }])
        callbacks.event({ type: 'delta', id: 'partial', content: 'Late callback' })
        expect(f.request.messages).toEqual(saved)
      } finally {
        f.request.operation.controller.abort()
        parent.abort()
        await stopped
        await runtime.stop()
      }
    },
  )

  it('cancels detached tools and drains only owned children and aborts before releasing the Agent', async () => {
    const f = fixture()
    const child = deferred()
    const aborted = deferred()
    const stopped = deferred()
    const unrelated = deferred()
    f.tools.mockImplementation((operation, runId, _context, signal) => {
      operation.children.set(child.promise, runId)
      operation.children.set(unrelated.promise, 'other-run')
      operation.aborts.set(aborted.promise, runId)
      operation.aborts.set(unrelated.promise, 'other-run')
      signal.addEventListener('abort', stopped.resolve, { once: true })
      return []
    })
    f.harness.run.mockRejectedValue(new Error('Run disconnected'))
    const result = expect(f.invocation().run()).rejects.toThrow('Run disconnected')
    try {
      await stopped.promise
      expect(f.request.operation.keys.size).toBe(0)
      expect(f.operations.hasAgent('project', 'agent')).toBe(true)
      child.resolve()
      await child.promise
      expect(f.operations.hasAgent('project', 'agent')).toBe(true)
    } finally {
      child.resolve()
      aborted.resolve()
    }
    await result
    expect(f.operations.agentRuns()).toEqual([])
    expect(f.harness.abort).not.toHaveBeenCalled()
    expect(f.request.operation.children.has(unrelated.promise)).toBe(true)
  })

  it('releases the lease and run key even when preparing a cloned context fails', async () => {
    const f = fixture()
    vi.spyOn(globalThis, 'structuredClone').mockImplementationOnce(() => {
      throw new Error('Invalid invocation context')
    })
    await expect(f.invocation().run()).rejects.toThrow('Invalid invocation context')
    expect(f.operations.agentRuns()).toEqual([])
    expect(f.request.operation.keys.size).toBe(0)
    expect(f.harness.connect).not.toHaveBeenCalled()
    expect(f.persist).toHaveBeenCalledOnce()
  })

  it('holds a writable workspace through detached-child cleanup and final evidence capture', async () => {
    const f = fixture()
    const child = deferred()
    const entered = deferred()
    const secondWriter = vi.fn()
    f.tools.mockImplementation((operation, runId) => {
      operation.children.set(child.promise, runId)
      return []
    })
    f.harness.run.mockImplementation(async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'message', id: 'answer', content: 'Changed the selected workspace.' })
      entered.resolve()
    })
    const first = f.invocation({ readOnly: false }).run()
    await entered.promise
    const next = f.operations.withWorkspace(
      f.request.directory,
      'next-writer',
      new AbortController().signal,
      async () => {
        expect(f.inspect).toHaveBeenCalledTimes(2)
        expect(f.request.executions[0]!.completedAt).not.toBeNull()
        secondWriter()
      },
    )
    try {
      await vi.waitFor(() => expect(f.request.operation.keys.size).toBe(0))
      expect(secondWriter).not.toHaveBeenCalled()
      expect(f.request.executions[0]!.completedAt).toBeNull()
    } finally {
      child.resolve()
      await Promise.all([first, next])
    }
    expect(secondWriter).toHaveBeenCalledOnce()
    expect(f.operations.agentRuns()).toEqual([])
  })

  it('reports final evidence failures even when a collaborator rejects without an Error', async () => {
    const f = fixture()
    f.inspect
      .mockResolvedValueOnce({
        id: 'before',
        head: 'head',
        capturedAt: 1,
        fileCount: 1,
      })
      .mockRejectedValueOnce(undefined)
    await expect(f.invocation().run()).rejects.toThrow('Unable to capture the resulting code state')
    expect(f.request.executions[0]).toMatchObject({
      status: 'failed',
      codeStateBefore: { id: 'before' },
      codeStateAfter: null,
      error: expect.stringContaining('Unable to capture the resulting code state'),
    })
    expect(f.error).toHaveBeenCalledWith(
      f.request.operation,
      f.request.member,
      'Execution evidence failed',
      expect.stringContaining('Unable to capture the resulting code state'),
    )
    expect(f.operations.agentRuns()).toEqual([])
  })
})
