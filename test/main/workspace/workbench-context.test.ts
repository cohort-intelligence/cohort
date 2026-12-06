import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as projectFiles from '../../../src/main/projects/project-files'
import * as projectGit from '../../../src/main/projects/git-diffs'
import { approval, deferred, fixture, idle } from './controller-fixture'
import { temporaryDirectory, testGit } from '../../support/project'

describe('selected-source workbench context', () => {
  it('supports offline tools and pins reads to a validated canonical-directory scope', async () => {
    const f = await fixture(false)
    const context = await f.controller.workbenchContext(f.projectId)
    expect(context.directory).toBe(await realpath(f.root))
    expect(context.scope.directoryKey).toMatch(/^[a-f0-9]{64}$/)
    const file = await f.controller.readWorkbenchFile(context.scope, 'feature.ts')
    expect(file).toMatchObject({
      scope: context.scope,
      file: { path: 'feature.ts', content: expect.stringContaining('"open"') },
    })
    expect(f.harness.calls).toEqual([])
    await expect(
      f.controller.readWorkbenchFile(
        { ...context.scope, directoryKey: 'renderer-selected-directory' },
        'feature.ts',
      ),
    ).rejects.toThrow('workspace changed')
    await expect(
      f.controller.readWorkbenchFile({ ...context.scope, sourceId: 'stale-source' }, 'feature.ts'),
    ).rejects.toThrow('workspace changed')
  })

  it('keeps canonical directory identity when HEAD changes, but invalidates old source tokens', async () => {
    const f = await fixture(false)
    const before = await f.controller.workbenchContext(f.projectId)
    await testGit(
      f.root,
      '-c',
      'user.name=Cohort Tests',
      '-c',
      'user.email=tests@example.invalid',
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      'Workbench fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
    )
    await f.controller.command({ type: 'refresh', projectId: f.projectId })
    const after = await f.controller.workbenchContext(f.projectId)
    expect(after.scope.directoryKey).toBe(before.scope.directoryKey)
    expect(after.scope.sourceId).not.toBe(before.scope.sourceId)
    await expect(f.controller.readWorkbenchFile(before.scope, 'feature.ts')).rejects.toThrow(
      'changed',
    )
    await expect(f.controller.gitStatus(before.scope)).rejects.toThrow('changed')
    await expect(
      f.controller.mutateGit(before.scope, {
        action: 'stage',
        revision: '0'.repeat(64),
        paths: ['feature.ts'],
      }),
    ).rejects.toThrow('changed')
    await expect(f.controller.resolveTerminalScope(before.scope)).resolves.toEqual(after)
  })

  it('uses the selected worktree, not the repository registration path or an old Agent pin', async () => {
    const f = await fixture(false)
    const original = await f.controller.workbenchContext(f.projectId)
    const selected = join(await temporaryDirectory(), 'selected')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'workbench', selected)
    await writeFile(join(selected, 'feature.ts'), 'export const selected = true\n')
    await f.controller.command({ type: 'select-workspace', projectId: f.projectId, path: selected })
    const context = await f.controller.workbenchContext(f.projectId)
    expect(context.directory).toBe(await realpath(selected))
    expect(context.scope.directoryKey).not.toBe(original.scope.directoryKey)
    expect(f.controller.snapshot().projects[0]!.path).toBe(f.root)
    expect((await f.controller.readWorkbenchFile(context.scope, 'feature.ts')).file.content).toBe(
      'export const selected = true\n',
    )
    await expect(f.controller.readWorkbenchFile(original.scope, 'feature.ts')).rejects.toThrow(
      'changed',
    )
  })

  it('rejects a late file result after switching the selected source', async () => {
    const f = await fixture(false)
    const context = await f.controller.workbenchContext(f.projectId)
    const selected = join(await temporaryDirectory(), 'selected')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'other', selected)
    const waiting = deferred()
    const entered = deferred()
    const original = projectFiles.readProjectFile
    vi.spyOn(projectFiles, 'readProjectFile').mockImplementationOnce(async (root, path) => {
      entered.resolve()
      await waiting.promise
      return original(root, path)
    })
    const pending = f.controller.readWorkbenchFile(context.scope, 'feature.ts')
    const assertion = expect(pending).rejects.toThrow('workspace changed')
    await entered.promise
    await f.controller.command({ type: 'select-workspace', projectId: f.projectId, path: selected })
    waiting.resolve()
    await assertion
  })

  it('allows app-driven branch creation and checkout while blocking concurrent active work', async () => {
    const f = await fixture(false)
    const initial = f.controller.snapshot().projects[0]!.workspace!
    await f.controller.command({
      type: 'create-branch',
      projectId: f.projectId,
      name: 'feature/from-terminal',
      base: { kind: 'worktree', value: f.root, head: initial.head! },
      checkout: true,
      expected: initial,
    })
    expect(await testGit(f.root, 'branch', '--show-current')).toBe('feature/from-terminal')
    const afterCreate = f.controller.snapshot().projects[0]!.workspace!
    await f.controller.command({
      type: 'switch-branch',
      projectId: f.projectId,
      branch: 'main',
      expected: afterCreate,
    })
    expect(await testGit(f.root, 'branch', '--show-current')).toBe('main')
  })

  it('pins Git staging to the selected worktree and rejects an old directory scope', async () => {
    const f = await fixture(false)
    const original = await f.controller.workbenchContext(f.projectId)
    const selected = join(await temporaryDirectory(), 'selected')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'git-review', selected)
    await writeFile(join(selected, 'selected-only.txt'), 'Selected working tree\n')
    await f.controller.command({ type: 'select-workspace', projectId: f.projectId, path: selected })
    const context = await f.controller.workbenchContext(f.projectId)
    const status = await f.controller.gitStatus(context.scope)
    if (status.state !== 'ready') throw new Error('Expected selected Git working tree.')
    await f.controller.mutateGit(context.scope, {
      action: 'stage',
      revision: status.revision,
      paths: ['selected-only.txt'],
    })
    expect(await testGit(selected, 'diff', '--cached', '--name-only')).toBe('selected-only.txt')
    expect(await testGit(f.root, 'diff', '--cached', '--name-only')).toBe('')
    await expect(f.controller.gitStatus(original.scope)).rejects.toThrow('changed')
    await expect(
      f.controller.mutateGit(original.scope, {
        action: 'stage',
        revision: status.revision,
        paths: ['selected-only.txt'],
      }),
    ).rejects.toThrow('changed')
  })

  it('allows Git staging with a live Terminal but serializes source mutations', async () => {
    const f = await fixture(false)
    const context = await f.controller.workbenchContext(f.projectId)
    await writeFile(join(f.root, 'feature.ts'), 'export const staged = true\n')
    const status = await f.controller.gitStatus(context.scope)
    if (status.state !== 'ready') throw new Error('Expected a Git working tree.')
    const waiting = deferred()
    const entered = deferred()
    const original = projectGit.mutateGit
    vi.spyOn(projectGit, 'mutateGit').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await waiting.promise
      return original(...args)
    })
    const mutation = { action: 'stage' as const, revision: status.revision, paths: ['feature.ts'] }
    const pending = f.controller.mutateGit(context.scope, mutation)
    try {
      await entered.promise
      expect(f.controller.hasActiveWork()).toBe(true)
      await expect(f.controller.mutateGit(context.scope, mutation)).rejects.toThrow('changing')
    } finally {
      waiting.resolve()
      await pending
    }
    const after = await f.controller.gitStatus(context.scope)
    expect(after.state === 'ready' && after.staged.map((file) => file.path)).toEqual(['feature.ts'])
  })

  it('allows staging, unstaging and committing via UI while an Agent run is active without aborting the run', async () => {
    const f = await fixture()
    await testGit(f.root, 'config', 'user.name', 'Cohort Tests')
    await testGit(f.root, 'config', 'user.email', 'tests@example.invalid')
    await testGit(f.root, 'branch', 'other-branch')
    const headBefore = await testGit(f.root, 'rev-parse', 'HEAD')
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      const answer = await callbacks.ask({ title: 'Continue after user Git commit', detail: '' })
      expect(answer.approved).toBe(true)
      callbacks.event({
        type: 'message',
        id: 'after-ui-commit',
        content: 'Agent finished cleanly after UI commit.',
      })
    }

    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Work while the user stages and commits changes.',
    })
    const pendingApproval = await approval(f.controller)

    await writeFile(join(f.root, 'feature.ts'), 'export const status = "committed-during-run"\n')
    const context = await f.controller.workbenchContext(f.projectId)
    const status = await f.controller.gitStatus(context.scope)
    if (status.state !== 'ready') throw new Error('Expected a Git working tree.')

    await f.controller.mutateGit(context.scope, {
      action: 'stage',
      revision: status.revision,
      paths: ['feature.ts'],
    })
    const stagedStatus = await f.controller.gitStatus(context.scope)
    if (stagedStatus.state !== 'ready') throw new Error('Expected staged Git working tree.')
    expect(stagedStatus.staged.map((file) => file.path)).toEqual(['feature.ts'])

    // Branch switches still block while the Agent is actively running.
    await expect(
      f.controller.command({
        type: 'switch-branch',
        projectId: f.projectId,
        branch: 'other-branch',
        expected: f.controller.snapshot().projects[0]!.workspace!,
      }),
    ).rejects.toThrow(/active work.*switching branches/)

    await f.controller.mutateGit(context.scope, {
      action: 'commit',
      revision: stagedStatus.revision,
      stagedRevision: stagedStatus.stagedRevision,
      message: 'feat: commit during active agent run',
    })
    const headAfter = await testGit(f.root, 'rev-parse', 'HEAD')
    expect(headAfter).not.toBe(headBefore)
    expect(await testGit(f.root, 'show', 'HEAD:feature.ts')).toBe(
      'export const status = "committed-during-run"',
    )

    // The active Agent run and its pending approval remain valid and finish without error.
    await f.controller.command({
      type: 'respond',
      approvalId: pendingApproval.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    const discussion = f.controller.snapshot().discussions[0]!
    expect(discussion.error).toBeNull()
    expect(discussion.messages.at(-1)?.content).toContain('Agent finished cleanly after UI commit.')
    expect(f.controller.snapshot().projects[0]!.workspace?.head).toBe(headAfter)
  })

  it('rejects a late Git status after changing the selected working directory', async () => {
    const f = await fixture(false)
    const context = await f.controller.workbenchContext(f.projectId)
    const selected = join(await temporaryDirectory(), 'selected')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'late-git', selected)
    const waiting = deferred()
    const entered = deferred()
    const original = projectGit.readGitSnapshot
    vi.spyOn(projectGit, 'readGitSnapshot').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await waiting.promise
      return original(...args)
    })
    const pending = f.controller.gitStatus(context.scope)
    const assertion = expect(pending).rejects.toThrow('changed')
    try {
      await entered.promise
      expect(f.controller.hasActiveWork()).toBe(false)
      await f.controller.command({
        type: 'select-workspace',
        projectId: f.projectId,
        path: selected,
      })
    } finally {
      waiting.resolve()
    }
    await assertion
  })

  it('drains passive Git reads during shutdown without treating polling as active Agent work', async () => {
    const f = await fixture(false)
    const context = await f.controller.workbenchContext(f.projectId)
    const waiting = deferred()
    const entered = deferred()
    const original = projectGit.readGitSnapshot
    vi.spyOn(projectGit, 'readGitSnapshot').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await waiting.promise
      return original(...args)
    })
    const pending = f.controller.gitStatus(context.scope)
    const assertion = expect(pending).rejects.toThrow('shutting down')
    await entered.promise
    expect(f.controller.hasActiveWork()).toBe(false)
    let stopped = false
    const shutdown = f.controller.shutdown().then(() => {
      stopped = true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(stopped).toBe(false)
    waiting.resolve()
    await assertion
    await shutdown
    expect(stopped).toBe(true)
  })
})
