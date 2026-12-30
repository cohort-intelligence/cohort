import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory, testGit } from '../../support/project'
import { defaultTeam } from '../../../src/shared/team'
import { inspectProject } from '../../../src/main/projects/project-files'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'
import { ToolGrantStore } from '../../../src/main/tools/storage/grants'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import {
  FakeHarness,
  saveTemplate,
  invoke,
  deferred,
  controllers,
  configuredTeam,
  fixture,
  idle,
  sourceStatus,
  approval,
} from './controller-fixture'

describe('WorkspaceController discussions and configuration', () => {
  describe('Coordinator startup and member recovery', () => {
    it('starts an unnamed tab, names it through the coordinator and persists the generated title', async () => {
      const f = await fixture(false)
      expect(f.controller.team(f.projectId).members).toHaveLength(1)
      const created = await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
      })
      const discussion = created.discussions.at(-1)!
      expect(discussion).toMatchObject({
        title: 'tab',
        titleSource: 'pending',
        memberId: 'coordinator',
      })
      f.harness.behavior = async (context, prompt, tools, callbacks) => {
        expect(context.member.id).toBe(context.project.team.coordinatorId)
        expect(prompt).toContain('Title source: pending')
        await invoke(tools, 'name_discussion', { title: 'Status filter' })
        callbacks.event({
          type: 'message',
          id: 'startup',
          content: 'Let us clarify the status filter.',
        })
      }
      await f.controller.command({
        type: 'send',
        discussionId: discussion.id,
        content: 'Plan a status filter.',
      })
      await idle(f.controller)
      expect(f.controller.snapshot().discussions.at(-1)).toMatchObject({
        title: 'Status filter',
        titleSource: 'coordinator',
        status: 'idle',
        error: null,
      })
      expect((await new WorkspaceStore(f.directory).load()).discussions.at(-1)!.title).toBe(
        'Status filter',
      )
      expect(await sourceStatus(f.root)).toBe('')
    })

    it('does not overwrite a manual name supplied while the coordinator is running', async () => {
      const f = await fixture(false)
      const discussion = (
        await f.controller.command({
          type: 'create-discussion',
          projectId: f.projectId,
        })
      ).discussions.at(-1)!
      const entered = deferred()
      const release = deferred()
      f.harness.behavior = async (_context, _prompt, tools) => {
        entered.resolve()
        await release.promise
        await expect(invoke(tools, 'name_discussion', { title: 'Generated' })).rejects.toThrow(
          /Only the user/,
        )
      }
      try {
        await f.controller.command({ type: 'send', discussionId: discussion.id, content: 'Start.' })
        await entered.promise
        await f.controller.command({
          type: 'rename-discussion',
          discussionId: discussion.id,
          title: 'My title',
        })
      } finally {
        release.resolve()
      }
      await idle(f.controller)
      expect(f.controller.snapshot().discussions.at(-1)).toMatchObject({
        title: 'My title',
        titleSource: 'user',
      })
    })

    it('does not configure members after the owning discussion is stopped', async () => {
      const f = await fixture(false)
      const entered = deferred()
      const release = deferred()
      f.harness.behavior = async (_context, _prompt, tools) => {
        entered.resolve()
        await release.promise
        await invoke(tools, 'create_agent', {
          reason: 'Configure a focused teammate.',
          agent: { name: 'Helper', prompt: 'Investigate the focused question.' },
        })
      }
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Set up.',
      })
      try {
        await entered.promise
        await f.controller.command({ type: 'stop-discussion', discussionId: f.discussionId })
      } finally {
        release.resolve()
      }
      await idle(f.controller)
      expect(f.controller.team(f.projectId).members).toHaveLength(1)
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(f.harness.calls).toHaveLength(1)
      expect(f.controller.snapshot().discussions[0]!.error).toMatch(/Stopped/)
    })

    it('refuses Coordinator replacement and a ninth member while preserving valid additions', async () => {
      const f = await fixture(false)
      const helpers = await Promise.all(
        Array.from({ length: 7 }, (_, index) =>
          saveTemplate(f.controller, `Helper ${index}`, 'Investigate a focused question.'),
        ),
      )
      f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
        await expect(
          invoke(tools, 'update_agent', {
            reason: 'Change myself.',
            memberId: 'coordinator',
            changes: { prompt: 'Replace coordinator instructions.' },
          }),
        ).rejects.toThrow(/cannot replace its own/)
        for (let index = 0; index < 7; index++)
          await invoke(tools, 'add_agent_from_library', {
            reason: 'Add a focused teammate.',
            agent: helpers[index],
          })
        await expect(
          invoke(tools, 'create_agent', {
            reason: 'Nine agents.',
            agent: { name: 'Ninth', prompt: 'Investigate a focused question.' },
          }),
        ).rejects.toThrow(/at most 8/)
        callbacks.event({
          type: 'message',
          id: 'result',
          content: 'Preserved the existing configuration.',
        })
      }
      await f.controller.command({ type: 'send', discussionId: f.discussionId, content: 'Plan.' })
      await idle(f.controller)
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(f.controller.team(f.projectId).members).toHaveLength(8)
      expect(f.controller.team(f.projectId).members[0]!.prompt).toBe(
        defaultTeam().members[0]!.prompt,
      )
      expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    })

    it('adds a focused teammate without approval or interrupting another member already working', async () => {
      const f = await fixture()
      const second = (
        await f.controller.command({
          type: 'create-discussion',
          projectId: f.projectId,
          title: 'Second',
        })
      ).discussions.at(-1)!
      const entered = deferred()
      const release = deferred()
      const agent = await saveTemplate(f.controller, 'Analyst', 'Investigate focused questions.')
      f.harness.behavior = async (context, _prompt, tools, callbacks) => {
        if (context.member.id === 'reviewer') {
          entered.resolve()
          await release.promise
        } else {
          await invoke(tools, 'add_agent_from_library', { reason: 'Add focused expertise.', agent })
        }
        callbacks.event({
          type: 'message',
          id: 'result',
          content: 'Continued the existing team work.',
        })
      }
      try {
        await f.controller.command({
          type: 'send',
          discussionId: second.id,
          memberId: 'reviewer',
          content: 'Investigate.',
        })
        await entered.promise
        await f.controller.command({
          type: 'send',
          discussionId: f.discussionId,
          content: 'Add focused expertise.',
        })
        await vi.waitFor(() => expect(f.controller.team(f.projectId).members).toHaveLength(4), {
          timeout: 20_000,
        })
        expect(f.controller.snapshot().agentRuns?.some((run) => run.memberId === 'reviewer')).toBe(
          true,
        )
        expect(f.controller.snapshot().approvals).toEqual([])
      } finally {
        release.resolve()
      }
      await idle(f.controller)
      expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    })

    it('does not escalate user cancellation of a member run', async () => {
      const f = await fixture()
      await f.controller.command({
        type: 'select-member',
        discussionId: f.discussionId,
        memberId: 'implementer',
      })
      f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
        await callbacks.ask({ title: 'Wait for user', detail: '' })
      }
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Investigate.',
      })
      await approval(f.controller)
      await f.controller.command({ type: 'stop-discussion', discussionId: f.discussionId })
      await idle(f.controller)
      expect(f.harness.calls).toHaveLength(1)
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(
        f.controller
          .snapshot()
          .activities.some((item) => item.label === 'Escalated to coordinator'),
      ).toBe(false)
    })
  })

  it('persists real project metadata and independent discussion configuration without mutating source', async () => {
    const f = await fixture()
    const before = (await inspectProject(f.root)).codeState
    await f.controller.command({
      type: 'rename-discussion',
      discussionId: f.discussionId,
      title: 'Architecture',
    })
    await f.controller.command({
      type: 'select-member',
      discussionId: f.discussionId,
      memberId: 'reviewer',
    })
    await f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: ['feature.ts'],
    })
    const second = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
      title: 'Tests',
    })
    await f.controller.command({
      type: 'archive-discussion',
      discussionId: second.discussions[1]!.id,
    })
    expect(f.controller.snapshot().projects[0]!.branch).toBe('main')
    expect(f.controller.snapshot().projects[0]!.scripts.test).toContain('node')
    const copy = f.controller.snapshot()
    copy.discussions[0]!.title = 'tampered'
    expect(f.controller.snapshot().discussions[0]!.title).toBe('Architecture')
    await f.controller.shutdown()
    const restored = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restored)
    const snapshot = await restored.initialize()
    expect(snapshot.discussions).toHaveLength(2)
    expect(snapshot.discussions[0]).toMatchObject({
      title: 'Architecture',
      memberId: 'reviewer',
      contextFiles: ['feature.ts'],
    })
    expect(snapshot.discussions[1]!.archived).toBe(true)
    expect((await inspectProject(f.root)).codeState).toMatchObject({
      id: before.id,
      head: before.head,
    })
    expect(await sourceStatus(f.root)).toBe('')
  })

  it('keeps scan failures visible and recovers after refreshing an available directory', async () => {
    const f = await fixture()
    const missing = join(await temporaryDirectory(), 'missing')
    const snapshot = await f.controller.openProject(missing)
    const project = snapshot.projects.at(-1)!
    expect(project.scanError).toBeTruthy()
    expect(project.codeState).toBeNull()
    await mkdir(missing)
    await testGit(missing, 'init', '--initial-branch=main', '--quiet')
    await writeFile(join(missing, 'hello.txt'), 'hello')
    const refreshed = await f.controller.command({ type: 'refresh', projectId: project.id })
    expect(refreshed.projects.at(-1)).toMatchObject({
      scanError: null,
      files: [{ path: 'hello.txt', size: 5 }],
    })
    await testGit(f.directory, 'init', '--initial-branch=main', '--quiet')
    await expect(f.controller.openProject(f.directory)).rejects.toThrow(/outside the source/)
    await expect(stat(join(f.directory, '.cohort'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves an invalid state file rather than silently overwriting it', async () => {
    const directory = await temporaryDirectory()
    await writeFile(join(directory, 'workspace.json'), '{corrupt')
    const controller = new WorkspaceController(directory, new FakeHarness())
    controllers.push(controller)
    expect((await controller.initialize()).storageError).toMatch(/Unable to load/)
    expect(() => controller.command({ type: 'select-project', projectId: 'missing' })).toThrow(
      /Unable to load/,
    )
    await controller.shutdown()
    expect(await readFile(join(directory, 'workspace.json'), 'utf8')).toBe('{corrupt')
  })

  it('scopes history, native event IDs, confirmed knowledge, and context to the owning discussion', async () => {
    const f = await fixture()
    const second = (
      await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
        title: 'Other',
      })
    ).discussions.at(-1)!.id
    await f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: ['feature.ts'],
    })
    const previous = (
      await f.controller.command({
        type: 'save-knowledge',
        projectId: f.projectId,
        discussionId: null,
        content: 'Obsolete requirement',
        supersedes: null,
      })
    ).knowledge[0]!.id
    await f.controller.command({
      type: 'save-knowledge',
      projectId: f.projectId,
      discussionId: null,
      content: 'Global current requirement',
      supersedes: previous,
    })
    await f.controller.command({
      type: 'save-knowledge',
      projectId: f.projectId,
      discussionId: second,
      content: 'Other private requirement',
      supersedes: null,
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'First topic',
    })
    await idle(f.controller)
    await f.controller.command({ type: 'send', discussionId: second, content: 'Second topic' })
    await idle(f.controller)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Continue first',
    })
    await idle(f.controller)
    expect(f.harness.calls).toHaveLength(3)
    expect(f.harness.calls[0]!.context.readOnly).toBe(false)
    expect(f.harness.calls[0]!.context.knowledge.map((item) => item.content)).toEqual([
      'Global current requirement',
    ])
    expect(f.harness.calls[0]!.prompt).toContain('Context file: feature.ts')
    expect(f.harness.calls[0]!.prompt).toContain('export const status')
    expect(f.harness.calls[1]!.context.history).toEqual([])
    expect(f.harness.calls[1]!.prompt).not.toContain('Context file:')
    expect(f.harness.calls[2]!.context.history.some((item) => item.content === 'First topic')).toBe(
      true,
    )
    expect(
      f.harness.calls[2]!.context.history.some((item) => item.content === 'Second topic'),
    ).toBe(false)
    expect(f.harness.calls[2]!.context.key).toBe(f.harness.calls[0]!.context.key)
    expect(f.harness.calls[1]!.context.key).not.toBe(f.harness.calls[0]!.context.key)
    const messages = f.controller.snapshot().discussions.flatMap((item) => item.messages)
    expect(new Set(messages.map((item) => item.id)).size).toBe(messages.length)
    expect(messages.every((item) => item.status === 'complete')).toBe(true)
    await f.controller.shutdown()
    const persisted = await new WorkspaceStore(f.directory).load()
    expect(persisted.discussions[0]!.messages).toHaveLength(4)
  })

  it('publishes and persists model/authentication failures instead of leaving a running discussion', async () => {
    const f = await fixture()
    f.harness.connectionError = new Error('Authentication required')
    await f.controller.command({ type: 'send', discussionId: f.discussionId, content: 'Hello' })
    await idle(f.controller)
    expect(f.controller.snapshot().connection).toMatchObject({
      status: 'error',
      error: 'Authentication required',
    })
    expect(f.controller.snapshot().discussions[0]).toMatchObject({
      status: 'idle',
      error: 'Authentication required',
    })
    expect(f.controller.snapshot().discussions[0]!.messages.at(-1)).toMatchObject({
      status: 'error',
      content: 'Authentication required',
    })
    f.harness.connectionError = null
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'error', message: 'Native session failed' })
    }
    await f.controller.command({ type: 'send', discussionId: f.discussionId, content: 'Try again' })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.error).toBe('Native session failed')
  })

  it('allows browsing members without invoking while blocking Team/context changes and releasing approvals on stop', async () => {
    const f = await fixture()
    let answer: unknown
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({
        type: 'activity',
        id: 'native-tool',
        label: 'read_file',
        detail: 'feature.ts',
        status: 'running',
      })
      answer = await callbacks.ask({
        title: 'Continue?',
        detail: 'Choose',
        choices: ['Yes', 'No'],
        allowFreeform: false,
      })
    }
    await f.controller.command({ type: 'send', discussionId: f.discussionId, content: 'Ask me' })
    const pending = await approval(f.controller)
    await f.controller.command({
      type: 'select-member',
      discussionId: f.discussionId,
      memberId: 'reviewer',
    })
    expect(f.controller.snapshot().agentRuns).toMatchObject([
      { memberId: 'coordinator', owner: 'user' },
    ])
    expect(f.harness.calls).toHaveLength(1)
    await expect(
      f.controller.command({ type: 'set-context', discussionId: f.discussionId, paths: [] }),
    ).rejects.toThrow(/Stop/)
    const withoutRunning = defaultTeam()
    withoutRunning.coordinatorId = 'replacement'
    withoutRunning.members[0] = { ...withoutRunning.members[0]!, id: 'replacement' }
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team: withoutRunning }),
    ).rejects.toThrow(/Stop/)
    await expect(
      f.controller.command({
        type: 'respond',
        approvalId: pending.id,
        approved: true,
        answer: 'Other',
      }),
    ).rejects.toThrow(/offered/)
    await f.controller.command({ type: 'stop-discussion', discussionId: f.discussionId })
    await idle(f.controller)
    expect(answer).toMatchObject({ approved: false })
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.harness.aborts).toHaveLength(1)
    expect(
      f.controller.snapshot().activities.find((item) => item.label === 'read_file')!.status,
    ).toBe('failed')
    await expect(
      f.controller.command({
        type: 'respond',
        approvalId: pending.id,
        approved: true,
        answer: 'Yes',
      }),
    ).rejects.toThrow(/no longer/)
  })

  it('revokes saved approvals across project discussions when Deny is saved without an intervening invocation', async () => {
    const f = await fixture()
    const snapshot = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
      title: 'Another conversation',
    })
    const other = snapshot.discussions.find((item) => item.title === 'Another conversation')!
    const sessions = [f.discussionId, other.id].map((id) => toolSessionId(f.projectId, id))
    const grants = new ToolGrantStore(new StoragePaths(f.directory))
    for (const session of sessions) {
      expect(await grants.approve(session, 'builtin/shell', 'identity', 0)).toBe(true)
    }
    const team = configuredTeam()
    team.tools = { builtins: ['shell'], permissions: { 'builtin/shell': 'deny' } }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    for (const session of sessions) {
      expect(await grants.inspect(session, 'builtin/shell', 'identity')).toMatchObject({
        approved: false,
      })
    }
    team.tools.permissions['builtin/shell'] = 'ask_once'
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    for (const session of sessions) {
      expect(await grants.inspect(session, 'builtin/shell', 'identity')).toMatchObject({
        approved: false,
      })
    }
    expect(f.harness.calls).toEqual([])
  })

  it('requires explicit Plugin risk acknowledgement for enablement, configuration, and assignment changes', async () => {
    const f = await fixture()
    const team = defaultTeam()
    team.plugins = [
      { id: 'skill', name: 'Skill', type: 'skill', enabled: false, directory: 'skills' },
    ]
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    team.plugins[0]!.enabled = true
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team }),
    ).rejects.toThrow(/execute code/)
    await f.controller.command({
      type: 'save-team',
      projectId: f.projectId,
      team,
      acknowledgePluginRisk: true,
    })
    team.members[0]!.plugins = ['skill']
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team }),
    ).rejects.toThrow(/Plugin risk/)
    await f.controller.command({
      type: 'save-team',
      projectId: f.projectId,
      team,
      acknowledgePluginRisk: true,
    })
    if (team.plugins[0]!.type === 'skill') team.plugins[0]!.directory = 'different'
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team }),
    ).rejects.toThrow(/Plugin risk/)
    expect(f.controller.team(f.projectId).plugins[0]).toMatchObject({ directory: 'skills' })
    team.plugins[0]!.enabled = false
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
  })

  it('deletes a discussion and removes its entire session folder while keeping other sessions and blocking busy deletions', async () => {
    const f = await fixture()
    const paths = new StoragePaths(f.directory)
    const sibling = (
      await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
        title: 'Keep me',
      })
    ).discussions.find((item) => item.title === 'Keep me')!
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    await f.controller.command({
      type: 'save-knowledge',
      projectId: f.projectId,
      discussionId: f.discussionId,
      content: 'Session-scoped note',
      supersedes: null,
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Generate session history',
    })
    await idle(f.controller)

    const sessionId = toolSessionId(f.projectId, f.discussionId)
    const sessionDir = paths.discussion(f.projectId, f.discussionId)
    await mkdir(paths.attachments(sessionId), { recursive: true })
    await writeFile(join(paths.attachments(sessionId), 'note.txt'), 'attached', 'utf8')
    await mkdir(paths.toolResults(sessionId), { recursive: true })
    await writeFile(join(paths.toolResults(sessionId), 'output.txt'), 'tool output', 'utf8')
    expect((await stat(sessionDir)).isDirectory()).toBe(true)
    expect((await stat(paths.toolGrants(sessionId))).isFile()).toBe(true)

    // Busy discussion cannot be deleted
    const hold = deferred()
    f.harness.behavior = async () => {
      await hold.promise
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Hold open',
    })
    await expect(
      f.controller.command({ type: 'delete-discussion', discussionId: f.discussionId }),
    ).rejects.toThrow(/Stop/)
    expect((await stat(sessionDir)).isDirectory()).toBe(true)
    hold.resolve()
    await idle(f.controller)

    // Delete removes discussion records and entire session folder on disk
    const afterDelete = await f.controller.command({
      type: 'delete-discussion',
      discussionId: f.discussionId,
    })
    expect(afterDelete.discussions.map((item) => item.id)).toEqual([sibling.id])
    expect(afterDelete.knowledge.some((item) => item.discussionId === f.discussionId)).toBe(false)
    expect(afterDelete.executions.some((item) => item.discussionId === f.discussionId)).toBe(false)
    expect(afterDelete.activities.some((item) => item.discussionId === f.discussionId)).toBe(false)
    await expect(stat(sessionDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await stat(paths.discussion(f.projectId, sibling.id))).isDirectory()).toBe(true)

    // Instant chat deletion also removes its personal session directory
    const instantSnapshot = await f.controller.command({ type: 'start-instant' })
    const instantChat = instantSnapshot.discussions.find((item) => item.projectId === 'personal')!
    const instantDir = paths.discussion('personal', instantChat.id)
    await mkdir(join(instantDir, 'runtime'), { recursive: true })
    await writeFile(join(instantDir, 'runtime', 'scratch.txt'), 'temp', 'utf8')
    expect((await stat(instantDir)).isDirectory()).toBe(true)
    const afterInstantDelete = await f.controller.command({
      type: 'delete-discussion',
      discussionId: instantChat.id,
    })
    expect(afterInstantDelete.discussions.some((item) => item.id === instantChat.id)).toBe(false)
    await expect(stat(instantDir)).rejects.toMatchObject({ code: 'ENOENT' })

    // Workspace reloads cleanly from disk without dangling session references
    await f.controller.shutdown()
    const reloaded = await new WorkspaceStore(f.directory).load()
    expect(reloaded.discussions.map((item) => item.id)).toEqual([sibling.id])
  })
})
