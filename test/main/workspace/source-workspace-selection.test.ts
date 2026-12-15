import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'
import { createAgentRequest } from '../../../src/main/agents/configuration/request'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import {
  FakeHarness,
  controllers,
  fixture,
  idle,
  sourceStatus,
  approval,
} from './controller-fixture'

describe('project branch and worktree selection', () => {
  const currentProject = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.controller.snapshot().projects.find((project) => project.id === f.projectId)!

  const base = (f: Awaited<ReturnType<typeof fixture>>) => ({
    kind: 'branch' as const,
    value: 'main',
    head: currentProject(f).branches!.find((branch) => branch.name === 'main')!.head,
  })

  it('creates branches without switching, preserves non-conflicting changes on checkout, and supports force checkout on conflicts', async () => {
    const f = await fixture()
    const initial = currentProject(f).workspace!
    await f.controller.command({
      type: 'create-branch',
      projectId: f.projectId,
      name: 'feature/local',
      base: base(f),
      checkout: false,
      expected: initial,
    })
    expect(currentProject(f).workspace).toEqual(initial)
    await writeFile(join(f.root, 'notes.txt'), 'keep these notes')
    await f.controller.command({
      type: 'switch-branch',
      projectId: f.projectId,
      branch: 'feature/local',
      expected: initial,
    })
    expect(currentProject(f)).toMatchObject({
      id: f.projectId,
      path: f.root,
      branch: 'feature/local',
      workspace: { path: f.root },
    })
    expect(currentProject(f).workspace!.id).not.toBe(initial.id)
    expect(await readFile(join(f.root, 'notes.txt'), 'utf8')).toBe('keep these notes')

    await writeFile(join(f.root, 'feature.ts'), 'export const status = "branch-commit"\n')
    await testGit(f.root, 'add', 'feature.ts')
    await testGit(
      f.root,
      '-c',
      'user.name=Cohort Tests',
      '-c',
      'user.email=tests@example.invalid',
      'commit',
      '-m',
      'Commit conflicting file on feature/local',
    )
    await f.controller.command({ type: 'refresh', projectId: f.projectId })
    const onFeature = currentProject(f).workspace!
    await writeFile(
      join(f.root, 'feature.ts'),
      'export const status = "local-uncommitted-conflict"\n',
    )

    await expect(
      f.controller.command({
        type: 'switch-branch',
        projectId: f.projectId,
        branch: 'main',
        expected: onFeature,
      }),
    ).rejects.toThrow(/Conflicting local changes prevented checkout.*feature\.ts/)
    expect(currentProject(f).branch).toBe('feature/local')
    expect(await readFile(join(f.root, 'feature.ts'), 'utf8')).toBe(
      'export const status = "local-uncommitted-conflict"\n',
    )

    await f.controller.command({
      type: 'switch-branch',
      projectId: f.projectId,
      branch: 'main',
      expected: currentProject(f).workspace!,
      force: true,
    })
    expect(currentProject(f).branch).toBe('main')
    expect(await readFile(join(f.root, 'feature.ts'), 'utf8')).toContain('"open"')
    expect(await readFile(join(f.root, 'notes.txt'), 'utf8')).toBe('keep these notes')
  })

  it('creates worktrees from committed HEADs, retains project identity and does not copy dirty files', async () => {
    const f = await fixture()
    const path = join(await temporaryDirectory(), 'new linked tree')
    await writeFile(join(f.root, 'feature.ts'), 'dirty original contents\n')
    await writeFile(join(f.root, 'private-notes.txt'), 'do not copy')
    await f.controller.command({
      type: 'create-worktree',
      projectId: f.projectId,
      path,
      branch: 'feature/worktree',
      base: { kind: 'worktree', value: f.root, head: currentProject(f).workspace!.head! },
      createBranch: true,
      open: true,
    })
    expect(f.controller.snapshot().projects).toHaveLength(1)
    expect(currentProject(f)).toMatchObject({
      path: f.root,
      branch: 'feature/worktree',
      workspace: { path },
    })
    expect(currentProject(f).team.members).toHaveLength(3)
    expect(f.controller.snapshot().discussions[0]!.id).toBe(f.discussionId)
    expect(await readFile(join(path, 'feature.ts'), 'utf8')).toContain('"open"')
    expect(currentProject(f).files.some((file) => file.path === 'private-notes.txt')).toBe(false)
    expect(await readFile(join(f.root, 'feature.ts'), 'utf8')).toBe('dirty original contents\n')
    const opened = await f.controller.openProject(path)
    expect(opened.activeProjectId).toBe(f.projectId)
    expect(opened.projects).toHaveLength(1)
    await f.controller.command({
      type: 'create-branch',
      projectId: f.projectId,
      name: 'from-worktree',
      base: { kind: 'worktree', value: path, head: currentProject(f).workspace!.head! },
      checkout: true,
      expected: currentProject(f).workspace!,
    })
    expect(currentProject(f).branch).toBe('from-worktree')
    expect(await testGit(f.root, 'branch', '--show-current')).toBe('main')
    const context = await f.controller.workbenchContext(f.projectId)
    expect(
      (await f.controller.readWorkbenchFile(context.scope, 'feature.ts')).file.content,
    ).toContain('"open"')
  })

  it('remembers the selected worktree after reopening and restarting', async () => {
    const f = await fixture()
    const path = join(await temporaryDirectory(), 'remembered')
    await f.controller.command({
      type: 'create-worktree',
      projectId: f.projectId,
      path,
      branch: 'remembered',
      base: base(f),
      createBranch: true,
      open: true,
    })
    await f.controller.shutdown()
    const restored = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restored)
    await restored.initialize()
    const snapshot = await restored.openProject(f.root)
    expect(snapshot.projects).toHaveLength(1)
    expect(snapshot.projects[0]!.workspace?.path).toBe(path)
    expect(snapshot.discussions[0]!.id).toBe(f.discussionId)
  })

  it('preserves discussion history and same-directory session stability across branch switches and worktrees', async () => {
    const f = await fixture()
    await testGit(f.root, 'branch', 'topic')
    const worktree = join(await temporaryDirectory(), 'linked-history')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'wt-topic', worktree)

    const requests: ReturnType<typeof createAgentRequest>[] = []
    const defaultBehavior = f.harness.behavior
    f.harness.behavior = async (context, prompt, tools, callbacks) => {
      requests.push(createAgentRequest(context, prompt, tools))
      await defaultBehavior(context, prompt, tools, callbacks)
    }

    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Observe main.',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'switch-branch',
      projectId: f.projectId,
      branch: 'topic',
      expected: currentProject(f).workspace!,
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Observe topic.',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'switch-branch',
      projectId: f.projectId,
      branch: 'main',
      expected: currentProject(f).workspace!,
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Observe main again.',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'select-workspace',
      projectId: f.projectId,
      path: worktree,
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Observe linked worktree.',
    })
    await idle(f.controller)

    expect(new Set(f.harness.calls.map((call) => call.context.key)).size).toBe(1)
    expect(f.harness.calls[1]!.context.history.map((item) => item.content)).toContain(
      'Observe main.',
    )
    expect(f.harness.calls[2]!.context.history.map((item) => item.content)).toContain(
      'Observe topic.',
    )
    expect(f.harness.calls[3]!.context.history.map((item) => item.content)).toContain(
      'Observe main again.',
    )
    // Same-directory branch switches keep sessionContext and systemPrompt stable for session reuse.
    expect(requests[1]!.sessionContext).toBe(requests[0]!.sessionContext)
    expect(requests[1]!.systemPrompt).toBe(requests[0]!.systemPrompt)
    expect(requests[2]!.sessionContext).toBe(requests[0]!.sessionContext)
    expect(requests[2]!.systemPrompt).toBe(requests[0]!.systemPrompt)
    // Switching to another worktree updates the working directory and systemPrompt while keeping history.
    expect(requests[3]!.directory).not.toBe(requests[0]!.directory)
    expect(requests[3]!.systemPrompt).not.toBe(requests[0]!.systemPrompt)
  })

  it.each(['branch', 'HEAD'] as const)(
    'keeps active runs, pending approvals, queued follow-ups and history intact across external %s changes',
    async (change) => {
      const f = await fixture(false)
      await testGit(f.root, 'branch', 'external')
      const worktree = join(await temporaryDirectory(), 'other-active-tree')
      await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'other-active', worktree)

      let turn = 0
      f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
        turn++
        if (turn === 1) {
          const answer = await callbacks.ask({ title: 'Continue after Git change?', detail: '' })
          expect(answer.approved).toBe(true)
          callbacks.event({ type: 'message', id: 'turn-1', content: 'Completed turn 1.' })
          return
        }
        callbacks.event({ type: 'message', id: `turn-${turn}`, content: `Completed turn ${turn}.` })
      }

      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Initial long task.',
      })
      const pending = await approval(f.controller)

      if (change === 'branch') {
        await testGit(f.root, 'switch', 'external')
      } else {
        await testGit(
          f.root,
          '-c',
          'user.name=Cohort Tests',
          '-c',
          'user.email=tests@example.invalid',
          'commit',
          '--allow-empty',
          '-m',
          'Advance HEAD during active run',
        )
      }

      await f.controller.command({ type: 'refresh', projectId: f.projectId })
      // Queueing from a different worktree directory is still rejected while the run is active.
      await f.controller.command({
        type: 'select-workspace',
        projectId: f.projectId,
        path: worktree,
      })
      await expect(
        f.controller.command({
          type: 'send',
          discussionId: f.discussionId,
          content: 'From another worktree.',
        }),
      ).rejects.toThrow(/another workspace/)
      await f.controller.command({
        type: 'select-workspace',
        projectId: f.projectId,
        path: f.root,
      })
      // Queueing a follow-up in the same directory still succeeds after branch/HEAD changed.
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Queued follow-up after Git change.',
      })

      await f.controller.command({
        type: 'respond',
        approvalId: pending.id,
        approved: true,
        answer: '',
      })
      await idle(f.controller)

      expect(f.harness.aborts).toEqual([])
      expect(f.controller.snapshot().approvals).toEqual([])
      const discussion = f.controller.snapshot().discussions[0]!
      expect(discussion.error).toBeNull()
      expect(f.controller.snapshot().executions.map((item) => item.status)).toEqual([
        'complete',
        'complete',
      ])
      expect(f.harness.calls).toHaveLength(2)
      expect(f.harness.calls[1]!.context.key).toBe(f.harness.calls[0]!.context.key)
      expect(f.harness.calls[1]!.context.history.map((item) => item.content)).toEqual([
        'Initial long task.',
        'Completed turn 1.',
      ])
    },
  )

  it('automatically refreshes source context and files before starting a new turn without losing history or compaction', async () => {
    const f = await fixture()
    const initial = currentProject(f).workspace!
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Initial turn on main.',
    })
    await idle(f.controller)

    await writeFile(join(f.root, 'terminal-added.ts'), 'export const added = true\n')
    await testGit(f.root, 'add', 'terminal-added.ts')
    await testGit(
      f.root,
      '-c',
      'user.name=Cohort Tests',
      '-c',
      'user.email=tests@example.invalid',
      'commit',
      '-m',
      'Add file in terminal',
    )
    await testGit(f.root, 'switch', '-c', 'terminal-branch')

    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Follow-up after terminal commit and branch switch.',
    })
    await idle(f.controller)

    const updated = currentProject(f)
    expect(updated.branch).toBe('terminal-branch')
    expect(updated.workspace?.branch).toBe('terminal-branch')
    expect(updated.workspace?.head).not.toBe(initial.head)
    expect(updated.workspace?.id).not.toBe(initial.id)
    expect(updated.files.some((file) => file.path === 'terminal-added.ts')).toBe(true)
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    expect(f.harness.calls).toHaveLength(2)
    expect(f.harness.calls[1]!.context.key).toBe(f.harness.calls[0]!.context.key)
    expect(f.harness.calls[1]!.context.history.map((item) => item.content)).toContain(
      'Initial turn on main.',
    )

    // Compaction continues to see earlier turns even after a commit and branch switch.
    await f.controller.command({
      type: 'compact-discussion',
      discussionId: f.discussionId,
    })
    await idle(f.controller)
    expect(f.harness.calls).toHaveLength(3)
    expect(f.harness.calls[2]!.context.compaction).toBe(true)
    expect(f.harness.calls[2]!.context.history.map((item) => item.content)).toContain(
      'Initial turn on main.',
    )
  })

  it('keeps an unavailable worktree selected with an explicit error until another directory is chosen', async () => {
    const f = await fixture()
    const path = join(await temporaryDirectory(), 'removed-source')
    await f.controller.command({
      type: 'create-worktree',
      projectId: f.projectId,
      path,
      branch: 'removed-source',
      base: base(f),
      createBranch: true,
      open: true,
    })
    const scope = (await f.controller.workbenchContext(f.projectId)).scope
    await rm(path, { recursive: true, force: true })
    await f.controller.command({ type: 'refresh', projectId: f.projectId })
    expect(currentProject(f)).toMatchObject({
      path: f.root,
      workspace: { path },
      files: [],
      changes: [],
      codeState: null,
      branch: null,
    })
    expect(currentProject(f).scanError).toBeTruthy()
    await expect(f.controller.readWorkbenchFile(scope, 'feature.ts')).rejects.toThrow()
    await f.controller.command({ type: 'select-workspace', projectId: f.projectId, path: f.root })
    expect(currentProject(f)).toMatchObject({ workspace: { path: f.root }, scanError: null })
  })

  it('leaves the selection and existing files intact when creation or workspace validation fails', async () => {
    const f = await fixture()
    const initial = currentProject(f).workspace!
    await expect(
      f.controller.command({
        type: 'create-branch',
        projectId: f.projectId,
        name: 'main',
        base: base(f),
        checkout: true,
        expected: initial,
      }),
    ).rejects.toThrow()
    const directory = await temporaryDirectory()
    await writeFile(join(directory, 'keep.txt'), 'existing user file')
    await expect(
      f.controller.command({
        type: 'create-worktree',
        projectId: f.projectId,
        path: directory,
        branch: 'new',
        base: base(f),
        createBranch: true,
        open: true,
      }),
    ).rejects.toThrow(/already exists/)
    const foreign = await makeRepository()
    await expect(
      f.controller.command({
        type: 'select-workspace',
        projectId: f.projectId,
        path: foreign,
      }),
    ).rejects.toThrow(/no longer belongs/)
    expect(currentProject(f).workspace).toEqual(initial)
    expect(await readFile(join(directory, 'keep.txt'), 'utf8')).toBe('existing user file')
    expect(await sourceStatus(f.root)).toBe('')
  })

  it('initializes a non-Git folder without creating commits while preserving saved Team and discussions', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'cohort-non-git-'))
    try {
      await writeFile(join(folder, 'notes.txt'), 'keep untouched\n')
      const data = join(await temporaryDirectory(), 'app-data')
      const harness = new FakeHarness()
      const controller = new WorkspaceController(data, harness)
      controllers.push(controller)
      await controller.initialize()
      const opened = await controller.openProject(folder)
      const oldId = opened.activeProjectId!
      expect(opened.projects[0]!.workspace?.repositoryPath).toBeNull()

      const customTeam = structuredClone(opened.projects[0]!.team)
      customTeam.members[0]!.prompt = 'Custom prompt before git init.'
      await controller.command({ type: 'save-team', projectId: oldId, team: customTeam })
      const withDiscussion = await controller.command({
        type: 'create-discussion',
        projectId: oldId,
        title: 'Pre-init topic',
      })
      const discussionId = withDiscussion.discussions[0]!.id

      const initialized = await controller.command({
        type: 'init-git-repository',
        projectId: oldId,
      })
      const project = initialized.projects[0]!
      expect(project.id).not.toBe(oldId)
      expect(initialized.activeProjectId).toBe(project.id)
      expect(project.workspace?.repositoryPath).toBeTruthy()
      expect(project.workspace?.head).toBeNull()
      expect(project.branches).toEqual([])
      expect(project.team.members[0]!.prompt).toBe('Custom prompt before git init.')
      expect(initialized.discussions).toEqual([
        expect.objectContaining({
          id: discussionId,
          projectId: project.id,
          title: 'Pre-init topic',
        }),
      ])
      expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('keep untouched\n')
      expect(await testGit(folder, 'status', '--porcelain')).toContain('?? notes.txt')

      await controller.shutdown()
      const restarted = new WorkspaceController(data, new FakeHarness())
      controllers.push(restarted)
      const reloaded = await restarted.initialize()
      expect(reloaded.projects[0]!.id).toBe(project.id)
      expect(reloaded.projects[0]!.team.members[0]!.prompt).toBe('Custom prompt before git init.')
      expect(reloaded.discussions[0]!.projectId).toBe(project.id)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
