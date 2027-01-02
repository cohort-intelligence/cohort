import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CheckRecord, Discussion, Project } from '../../../src/shared/contracts'
import { defaultTeam } from '../../../src/shared/team'
import { createHostTools } from '../../../src/main/agents/host-tools'
import type { RunContext } from '../../../src/main/agents/interfaces/invocation'
import { OperationRegistry } from '../../../src/main/agents/operations'
import * as projectFiles from '../../../src/main/projects/project-files'

afterEach(() => vi.restoreAllMocks())

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture() {
  const project: Project = {
    id: 'project',
    path: 'source',
    name: 'Project',
    branch: null,
    team: defaultTeam(),
    files: [],
    changes: [],
    scripts: {},
    codeState: null,
    scanError: null,
    lastOpenedAt: 0,
  }
  const discussion: Discussion = {
    id: 'topic',
    projectId: 'project',
    title: 'tab',
    titleSource: 'pending',
    memberId: project.team.members[0]!.id,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    contextFiles: [],
    messages: [],
    status: 'idle',
    error: null,
  }
  const registry = new OperationRegistry({
    requireOpen: () => {},
    storageError: () => null,
  })
  const operation = registry.create('project', 'topic')
  const context: RunContext = {
    key: 'conversation',
    project,
    member: project.team.members[0]!,
    directory: 'source',
    readOnly: true,
    history: [],
    knowledge: [],
    purpose: 'discussion',
  }
  const check: CheckRecord = {
    id: 'check',
    projectId: project.id,
    discussionId: discussion.id,
    runId: 'run',
    memberId: context.member.id,
    workspace: { id: 'workspace', path: 'source', repositoryPath: null, branch: null, head: null },
    name: 'test',
    command: 'npm run test',
    status: 'passed',
    output: 'Passed',
    exitCode: 0,
    codeState: { id: 'state', head: null, capturedAt: 0, fileCount: 0 },
    completedAt: 0,
  }
  type Collaborators = Parameters<typeof createHostTools>[1]
  const collaborators: Collaborators = {
    checkStopped: vi.fn(),
    activity: vi.fn(),
    persist: vi.fn(async () => {}),
    project: () => project,
    discussion: () => discussion,
    runCheck: vi.fn<Collaborators['runCheck']>(async () => check),
    dispatchTargets: vi.fn<Collaborators['dispatchTargets']>(),
    reserveAgent: vi.fn(),
    releaseAgent: vi.fn(),
    callMember: vi.fn<Collaborators['callMember']>(),
    listAgentCapabilities: vi.fn<Collaborators['listAgentCapabilities']>(),
    addAgents: vi.fn<Collaborators['addAgents']>(),
    updateAgent: vi.fn<Collaborators['updateAgent']>(),
    removeAgents: vi.fn<Collaborators['removeAgents']>(),
    isPeerBusy: vi.fn(() => false),
    askPeer: vi.fn<Collaborators['askPeer']>(),
    coordinate: vi.fn<Collaborators['coordinate']>(),
  }
  const build = () =>
    createHostTools(
      { operation, runId: 'run', context, signal: operation.controller.signal },
      collaborators,
    )
  return { operation, context, check, collaborators, build }
}

describe('host tool ownership boundary', () => {
  it.each([false, true])(
    'reads project diffs with two strong inspections and rejects changed code: %s',
    async (changed) => {
      const f = fixture()
      const before = {
        branch: 'main',
        files: [],
        scripts: {},
        changes: [
          { path: 'one.ts', previousPath: null, status: '?' },
          { path: 'two.ts', previousPath: null, status: '?' },
        ],
        codeState: { id: 'before', head: 'head', capturedAt: 1, fileCount: 2 },
      }
      const inspect = vi
        .spyOn(projectFiles, 'inspectProject')
        .mockResolvedValueOnce(before)
        .mockResolvedValueOnce({
          ...before,
          codeState: { ...before.codeState, id: changed ? 'after' : 'before' },
        })
      const read = vi.spyOn(projectFiles, 'readProjectDiff').mockResolvedValue('patch')
      const tool = f.build().find((tool) => tool.name === 'project_diff')!
      const result = Promise.resolve(
        tool.handler!(
          {},
          {
            sessionId: 'session',
            toolCallId: 'call',
            toolName: tool.name,
            arguments: {},
          },
        ),
      )
      if (changed) await expect(result).rejects.toThrow('The code changed while reading')
      else
        await expect(result).resolves.toEqual({ diff: 'patch\npatch', codeState: before.codeState })
      expect(inspect).toHaveBeenCalledTimes(2)
      expect(read.mock.calls).toEqual([
        ['source', 'one.ts', 'HEAD', before.changes],
        ['source', 'two.ts', 'HEAD', before.changes],
      ])
    },
  )

  it('preserves fixed protocol tool names, ordering, and purpose restrictions', () => {
    const f = fixture()
    expect(f.build().map((tool) => tool.name)).toEqual([
      'project_diff',
      'run_project_check',
      'call_agent',
      'team_meeting',
      'name_discussion',
      'list_agent_capabilities',
      'create_agent',
      'add_agent_from_library',
      'propose_agent_template',
      'update_agent',
      'remove_agent',
    ])
    f.context.purpose = 'recovery'
    f.context.coordination = true
    expect(f.build().map((tool) => tool.name)).toEqual(['project_diff'])
    f.context.coordination = false
    f.context.member = { ...f.context.member, id: 'specialist' }
    f.context.purpose = 'delegation'
    expect(f.build().map((tool) => tool.name)).toEqual([
      'project_diff',
      'run_project_check',
      'escalate_to_coordinator',
    ])
  })

  it('grants delegation only to the Teamâ€™s designated ID, regardless of name or member order', () => {
    const f = fixture()
    const lead = { ...f.context.member, id: 'custom-lead', name: 'Lead' }
    f.context.project.team.members.push(lead)
    f.context.project.team.coordinatorId = lead.id
    expect(f.build().map((tool) => tool.name)).not.toContain('call_agent')
    f.context.member = lead
    expect(f.build().map((tool) => tool.name)).toContain('call_agent')
  })

  it.each(['answered', 'busy'] as const)(
    'allows only one alternate after a busy peer, even when the alternate is %s',
    async (status) => {
      const f = fixture()
      f.context.member = { ...f.context.member, id: 'caller' }
      f.context.project.team.members.push(
        f.context.member,
        ...['first', 'second', 'third'].map((id) => ({ ...f.context.member, id, name: id })),
      )
      const gate = deferred<{ status: 'busy'; memberId: string }>()
      const alternate =
        status === 'busy'
          ? { status, memberId: 'second' }
          : { status, memberId: 'second', guidance: 'Verified.' }
      const consult = vi
        .mocked(f.collaborators.askPeer)
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValueOnce(alternate)
      const tool = f.build().find((tool) => tool.name === 'ask_peer')!
      const ask = async (memberId: string) => {
        const args = { memberId, question: 'Which version?' }
        return tool.handler!(args, {
          sessionId: 'session',
          toolCallId: memberId,
          toolName: tool.name,
          arguments: args,
        })
      }
      const first = ask('first')
      await expect(ask('second')).rejects.toThrow(/Only one/)
      gate.resolve({ status: 'busy', memberId: 'first' })
      await expect(first).resolves.toMatchObject({ status: 'busy' })
      await expect(ask('first')).rejects.toThrow(/different teammate/)
      await expect(ask('second')).resolves.toEqual(alternate)
      await expect(ask('third')).rejects.toThrow(/Only one/)
      expect(consult).toHaveBeenCalledTimes(2)
    },
  )

  it('registers pending children under the invoking run until the handler settles', async () => {
    const f = fixture()
    const gate = deferred<CheckRecord>()
    vi.mocked(f.collaborators.runCheck).mockReturnValue(gate.promise)
    const tool = f.build().find((tool) => tool.name === 'run_project_check')!
    const args = { name: 'test' }
    const result = tool.handler!(args, {
      sessionId: 'session',
      toolCallId: 'call',
      toolName: tool.name,
      arguments: args,
    })
    expect([...f.operation.children.values()]).toEqual(['run'])
    gate.resolve(f.check)
    expect(await result).toEqual(f.check)
    expect(f.operation.children.size).toBe(0)
    expect(f.collaborators.checkStopped).toHaveBeenCalledTimes(2)
  })

  it('denies late handler results after cancellation and persists before rejecting', async () => {
    const f = fixture()
    const gate = deferred<CheckRecord>()
    const persistence = deferred<void>()
    vi.mocked(f.collaborators.runCheck).mockReturnValue(gate.promise)
    vi.mocked(f.collaborators.persist).mockReturnValue(persistence.promise)
    const tool = f.build().find((tool) => tool.name === 'run_project_check')!
    const args = { name: 'test' }
    const result = Promise.resolve(
      tool.handler!(args, {
        sessionId: 'session',
        toolCallId: 'call',
        toolName: tool.name,
        arguments: args,
      }),
    )
    const rejected = expect(result).rejects.toThrow('Stopped by the user.')
    f.operation.controller.abort()
    gate.resolve(f.check)
    await vi.waitFor(() => expect(f.collaborators.persist).toHaveBeenCalledOnce())
    expect(f.operation.children.size).toBe(1)
    expect(f.collaborators.activity).toHaveBeenCalledWith(
      'project',
      'topic',
      'run',
      f.context.member.id,
      'Run project check',
      'Stopped by the user.',
      'denied',
    )
    persistence.resolve()
    await rejected
    expect(f.operation.children.size).toBe(0)
  })
})
