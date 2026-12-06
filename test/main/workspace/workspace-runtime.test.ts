import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memberFixture, projectFixture } from '../../support/renderer'
import type { PersistentState, WorkspaceSnapshot } from '../../../src/shared/contracts'
import { defaultGlobalSettings } from '../../../src/shared/settings'
import type { Harness, RunCallbacks } from '../../../src/main/agents/interfaces/invocation'
import * as projectFiles from '../../../src/main/projects/project-files'
import * as sourceWorkspaces from '../../../src/main/projects/source-workspaces'
import { SettingsStore, settingsHash } from '../../../src/main/storage/settings-store'
import { emptyState, WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  realpath: vi.fn(async (path: string) => path),
}))

const controllers: WorkspaceController[] = []
const finishRuns: (() => void)[] = []
afterEach(async () => {
  finishRuns.splice(0).forEach((finish) => finish())
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function fixture() {
  vi.useFakeTimers()
  vi.setSystemTime(100)
  const directory = resolve(process.cwd(), '.runtime-unit-data')
  const project = projectFixture()
  project.path = resolve(process.cwd(), '.runtime-unit-source')
  project.team.members.push(
    memberFixture('first', 'implementer'),
    memberFixture('second', 'reviewer'),
  )
  const settings = { version: 1 as const, team: project.team }
  project.settingsHash = settingsHash(settings)
  vi.spyOn(SettingsStore.prototype, 'initializeGlobal').mockResolvedValue(defaultGlobalSettings())
  vi.spyOn(SettingsStore.prototype, 'global').mockResolvedValue(defaultGlobalSettings())
  vi.spyOn(SettingsStore.prototype, 'repository').mockResolvedValue(settings)
  const state = emptyState()
  state.projects.push(project)
  state.discussions.push({
    id: 'discussion',
    projectId: project.id,
    title: 'Topic',
    titleSource: 'user',
    memberId: 'coordinator',
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    contextFiles: [],
    messages: [],
    status: 'idle',
    error: null,
  })
  vi.spyOn(WorkspaceStore.prototype, 'load').mockResolvedValue(state)
  const saved: PersistentState[] = []
  const save = vi.spyOn(WorkspaceStore.prototype, 'save').mockImplementation(async (value) => {
    saved.push(structuredClone(value))
  })
  vi.spyOn(projectFiles, 'inspectProject').mockResolvedValue({
    branch: 'main',
    files: [],
    changes: [],
    scripts: { test: 'test-script' },
    codeState: project.codeState!,
  })
  vi.spyOn(sourceWorkspaces, 'inspectWorkspace').mockImplementation(async (path) => ({
    path,
    repositoryPath: join(path, '.git'),
    branch: 'main',
    head: project.codeState!.head,
    operation: null,
  }))
  vi.spyOn(sourceWorkspaces, 'listRepositoryWorkspaces').mockResolvedValue({
    worktrees: [],
    branches: [],
  })
  const gate = deferred()
  finishRuns.push(gate.resolve)
  const captured = new Map<string, RunCallbacks>()
  const harness: Harness = {
    resetAccount: vi.fn(async () => {}),
    connect: vi.fn<Harness['connect']>(async () => ({
      status: 'ready',
      authenticated: true,
      error: null,
      models: [],
    })),
    run: vi.fn(async (context, _prompt, _tools, callbacks) => {
      captured.set(context.member.id, callbacks)
      await gate.promise
    }),
    abort: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }
  const controller = new WorkspaceController(directory, harness)
  controllers.push(controller)
  await controller.initialize()
  return { controller, captured, gate, save, saved }
}

describe('workspace runtime publication', () => {
  it('coalesces text and reasoning deltas without losing content, and publishes approvals immediately', async () => {
    const f = await fixture()
    await f.controller.command({
      type: 'send',
      discussionId: 'discussion',
      memberId: 'first',
      content: 'Inspect',
    })
    await vi.waitFor(() => expect(f.captured.has('first')).toBe(true))
    const observed: WorkspaceSnapshot[] = []
    const unsubscribe = f.controller.subscribe((snapshot) => observed.push(snapshot))
    f.save.mockClear()
    const callbacks = f.captured.get('first')!
    for (let index = 0; index < 100; index++) {
      callbacks.event({ type: 'delta', id: 'answer', content: 'x' })
      callbacks.event({ type: 'reasoning_delta', id: 'thought', content: 'y' })
    }
    expect(observed).toEqual([])
    await vi.advanceTimersByTimeAsync(50)
    expect(observed).toHaveLength(1)
    expect(f.save).toHaveBeenCalledTimes(1)
    expect(observed[0]!.discussions[0]!.messages.map((message) => message.content)).toEqual([
      'Inspect',
      'x'.repeat(100),
      'y'.repeat(100),
    ])
    callbacks.event({ type: 'delta', id: 'answer', content: 'final' })
    const approval = callbacks.ask({ title: 'Continue?', detail: '' })
    expect(observed.at(-1)!.approvals).toHaveLength(1)
    expect(observed.at(-1)!.discussions[0]!.messages[1]!.content).toBe(`${'x'.repeat(100)}final`)
    await f.controller.command({
      type: 'respond',
      approvalId: f.controller.snapshot().approvals[0]!.id,
      approved: true,
      answer: '',
    })
    await approval
    f.gate.resolve()
    await vi.waitFor(() => expect(f.controller.hasActiveWork()).toBe(false))
    expect(observed.at(-1)!.discussions[0]!.messages[1]).toMatchObject({
      content: `${'x'.repeat(100)}final`,
      status: 'complete',
    })
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('coalesces activity-only events for subscribed renderers, without saving runtime state or inferring a quiet failure', async () => {
    const f = await fixture()
    await f.controller.command({
      type: 'send',
      discussionId: 'discussion',
      memberId: 'first',
      content: 'Inspect',
    })
    await vi.waitFor(() => expect(f.captured.has('first')).toBe(true))
    const initial = f.controller.snapshot().agentRuns![0]!
    const observed: WorkspaceSnapshot[] = []
    const unsubscribe = f.controller.subscribe((snapshot) => observed.push(snapshot))
    f.save.mockClear()
    const callbacks = f.captured.get('first')!
    for (let index = 0; index < 20; index++) {
      vi.setSystemTime(200 + index)
      callbacks.event({ type: 'runtime_activity' })
    }
    expect(observed).toEqual([])
    await vi.advanceTimersByTimeAsync(99)
    expect(observed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(observed).toHaveLength(1)
    expect(observed[0]!.agentRuns![0]).toMatchObject({
      startedAt: initial.startedAt,
      lastActivityAt: 219,
    })
    expect(f.save).not.toHaveBeenCalled()
    expect(observed[0]!.discussions[0]!.messages).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(observed).toHaveLength(1)
    expect(f.controller.snapshot().agentRuns![0]).toMatchObject({
      startedAt: initial.startedAt,
      lastActivityAt: 219,
    })
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    f.gate.resolve()
    await vi.waitFor(() => expect(f.controller.hasActiveWork()).toBe(false))
    expect(f.controller.snapshot().agentRuns).toEqual([])
    expect(JSON.stringify(f.saved)).not.toMatch(/lastActivityAt|agentRuns/)
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('observes only the approval owner and response, ignores cancelled callbacks while retaining draining leases', async () => {
    const f = await fixture()
    for (const memberId of ['first', 'coordinator']) {
      await f.controller.command({
        type: 'send',
        discussionId: 'discussion',
        memberId,
        content: 'Inspect',
      })
    }
    await vi.waitFor(() => expect(f.captured.size).toBe(2))
    vi.setSystemTime(300)
    const callbacks = f.captured.get('first')!
    const pending = callbacks.ask({ title: 'Edit?', detail: '' })
    let runs = f.controller.snapshot().agentRuns!
    expect(runs.find((run) => run.memberId === 'first')!.lastActivityAt).toBe(300)
    expect(runs.find((run) => run.memberId === 'coordinator')!.lastActivityAt).toBeUndefined()
    const approval = f.controller.snapshot().approvals[0]!
    vi.setSystemTime(500)
    await f.controller.command({
      type: 'respond',
      approvalId: approval.id,
      approved: true,
      answer: '',
    })
    expect(await pending).toEqual({ approved: true, answer: '' })
    expect(
      f.controller.snapshot().agentRuns!.find((run) => run.memberId === 'first')!.lastActivityAt,
    ).toBe(500)
    await f.controller.command({
      type: 'stop-discussion',
      discussionId: 'discussion',
      memberId: 'first',
    })
    vi.setSystemTime(700)
    callbacks.event({ type: 'runtime_activity' })
    runs = f.controller.snapshot().agentRuns!
    expect(runs).toHaveLength(2)
    expect(runs.find((run) => run.memberId === 'first')!.lastActivityAt).toBe(500)
    f.gate.resolve()
    await vi.waitFor(() => expect(f.controller.hasActiveWork()).toBe(false))
    expect(f.controller.snapshot().agentRuns).toEqual([])
  })
})
