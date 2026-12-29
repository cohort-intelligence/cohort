import { mkdir, mkdtemp, realpath, rm, rmdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as projectFiles from '../../../src/main/projects/project-files'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { temporaryDirectory, testGit } from '../../support/project'
import { controllers, FakeHarness, fixture, personalFixture } from './controller-fixture'

const externalDirectories: string[] = []
afterEach(async () => {
  for (const directory of externalDirectories.splice(0))
    await rm(directory, { recursive: true, force: true })
})
async function nonGitDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'cohort-recent-'))
  externalDirectories.push(directory)
  return directory
}

describe('recent folders and worktrees', () => {
  it('starts only the first discussion on Recent, not on ordinary folder open', async () => {
    const f = await personalFixture()
    const opened = await f.controller.openProject(await nonGitDirectory())
    const entry = opened.recentWorkspaces![0]!
    expect(opened.discussions.some((item) => item.projectId === entry.projectId)).toBe(false)
    const resume = () => f.controller.command({ type: 'open-recent-workspace', id: entry.id })
    const first = await resume()
    const discussions = first.discussions.filter((item) => item.projectId === entry.projectId)
    expect(discussions).toHaveLength(1)
    await f.controller.command({ type: 'select-personal' })
    const again = await resume()
    expect(again.discussions.filter((item) => item.projectId === entry.projectId)).toEqual(
      discussions,
    )
    const saved = await new WorkspaceStore(f.directory).load()
    expect(saved.discussions.filter((item) => item.projectId === entry.projectId)).toEqual(
      discussions,
    )
  })

  it('records actual worktree directories and restores the primary directory exactly', async () => {
    const f = await fixture(false)
    const primary = f.controller.snapshot().recentWorkspaces![0]!
    const selected = join(await temporaryDirectory(), 'selected-worktree')
    await testGit(f.root, 'worktree', 'add', '--quiet', '-b', 'recent-worktree', selected)
    const switched = await f.controller.command({
      type: 'select-workspace',
      projectId: f.projectId,
      path: selected,
    })
    expect(switched.recentWorkspaces).toHaveLength(2)
    const worktree = switched.recentWorkspaces![0]!
    expect(worktree).toMatchObject({
      projectId: f.projectId,
      path: await realpath(selected),
      branch: 'recent-worktree',
      worktree: true,
    })
    expect(worktree.id).not.toBe(primary.id)
    await f.controller.command({ type: 'select-personal' })
    const opened = await f.controller.command({ type: 'open-recent-workspace', id: primary.id })
    expect(opened.projects[0]!.workspace!.path).toBe(await realpath(f.root))
    expect(opened.recentWorkspaces![0]!.id).toBe(primary.id)
    const reopened = await f.controller.command({ type: 'open-recent-workspace', id: worktree.id })
    expect(reopened.projects[0]!.workspace!.path).toBe(await realpath(selected))
    expect(reopened.recentWorkspaces![0]!.id).toBe(worktree.id)
  })

  it('does not reorder recents for refreshes, HEAD changes, Personal navigation or startup', async () => {
    const f = await fixture(false)
    const before = f.controller.snapshot().recentWorkspaces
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
      'Recent identity fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
    )
    await f.controller.command({ type: 'refresh', projectId: f.projectId })
    await f.controller.command({ type: 'select-personal' })
    expect(f.controller.snapshot().recentWorkspaces).toEqual(before)
    await f.controller.shutdown()
    const inspect = vi.spyOn(projectFiles, 'inspectProject')
    const controller = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(controller)
    const restored = await controller.initialize()
    expect(restored.activeProjectId).toBeNull()
    expect(restored.recentWorkspaces).toEqual(before)
    expect(inspect).not.toHaveBeenCalled()
  })

  it('does not widen a recent folder to a newly initialized parent repository', async () => {
    const f = await personalFixture()
    const parent = await nonGitDirectory()
    const folder = join(parent, 'notes')
    await mkdir(folder)
    const opened = await f.controller.openProject(folder)
    const entry = opened.recentWorkspaces![0]!
    const before = await f.controller.command({ type: 'select-personal' })
    await testGit(parent, 'init', '--initial-branch=main', '--quiet')

    await expect(
      f.controller.command({ type: 'open-recent-workspace', id: entry.id }),
    ).rejects.toThrow(/Open folder/)
    const after = f.controller.snapshot()
    expect(after.activeProjectId).toBeNull()
    expect(after.projects).toEqual(before.projects)
    expect(after.discussions).toEqual(before.discussions)
    expect(after.recentWorkspaces).toEqual(before.recentWorkspaces)

    const explicit = await f.controller.openProject(folder)
    expect(explicit.recentWorkspaces![0]!.path).toBe(await realpath(parent))
  })

  it('keeps unavailable recents, reports the error and does not change the active scope', async () => {
    const f = await personalFixture()
    const folder = join(await nonGitDirectory(), 'missing-folder')
    await mkdir(folder)
    const opened = await f.controller.openProject(folder)
    const entry = opened.recentWorkspaces![0]!
    await f.controller.command({ type: 'select-personal' })
    await rmdir(folder)
    await expect(
      f.controller.command({ type: 'open-recent-workspace', id: entry.id }),
    ).rejects.toThrow('This workspace is unavailable')
    const state = f.controller.snapshot()
    expect(state.activeProjectId).toBeNull()
    expect(state.projects).toHaveLength(1)
    expect(state.recentWorkspaces).toEqual(opened.recentWorkspaces)
  })

  it('removes only the recent record, keeping the folder, registered project and history', async () => {
    const f = await fixture(false)
    const entry = f.controller.snapshot().recentWorkspaces![0]!
    const snapshot = await f.controller.command({
      type: 'remove-recent-workspace',
      id: entry.id,
    })
    expect(snapshot.recentWorkspaces).toEqual([])
    expect(snapshot.projects).toHaveLength(1)
    expect(snapshot.discussions[0]!.id).toBe(f.discussionId)
    expect((await stat(f.root)).isDirectory()).toBe(true)
    expect((await new WorkspaceStore(f.directory).load()).recentWorkspaces).toEqual([])
    await expect(
      f.controller.command({ type: 'remove-recent-workspace', id: entry.id }),
    ).rejects.toThrow('no longer in the list')
  })

  it('bounds persisted MRU to twenty actual folders and deduplicates explicit reopens', async () => {
    const f = await personalFixture()
    const parent = await nonGitDirectory()
    for (let index = 0; index < 21; index++) {
      const path = join(parent, `folder-${index}`)
      await mkdir(path)
      await f.controller.openProject(path)
    }
    const before = f.controller.snapshot().recentWorkspaces!
    expect(before).toHaveLength(20)
    expect(before[0]!.path).toBe(await realpath(join(parent, 'folder-20')))
    expect(before.some((item) => item.path === join(parent, 'folder-0'))).toBe(false)
    await f.controller.openProject(join(parent, 'folder-1'))
    const after = f.controller.snapshot().recentWorkspaces!
    expect(after).toHaveLength(20)
    expect(after[0]!.path).toBe(await realpath(join(parent, 'folder-1')))
    expect(new Set(after.map((item) => item.id)).size).toBe(20)
    expect((await new WorkspaceStore(f.directory).load()).recentWorkspaces).toEqual(after)
  })
})
