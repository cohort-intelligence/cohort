import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mutateGit, readGitDiff, readGitSnapshot } from '../../../src/main/projects/git-diffs'
import { parseGitStatus } from '../../../src/main/projects/git-status-parser'
import * as projectFiles from '../../../src/main/projects/project-files'
import { inspectWorkspace } from '../../../src/main/projects/source-workspaces'
import { GIT_DIFF_LIMITS, type GitReadySnapshot } from '../../../src/shared/git-diffs'
import type { WorkbenchContext } from '../../../src/shared/workbench'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'

const trashItem = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>())
vi.mock('electron', () => ({ shell: { trashItem } }))
const folders: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

async function ordinaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'cohort-git-diffs-'))
  folders.push(folder)
  return folder
}

async function context(directory: string): Promise<WorkbenchContext> {
  return {
    directory: await realpath(directory),
    scope: { projectId: 'project', sourceId: 'source', directoryKey: 'directory' },
  }
}

async function ready(target: WorkbenchContext): Promise<GitReadySnapshot> {
  const snapshot = await readGitSnapshot(target)
  expect(snapshot.state).toBe('ready')
  if (snapshot.state !== 'ready') throw new Error('Expected a Git working tree.')
  return snapshot
}

async function identity(root: string): Promise<void> {
  await testGit(root, 'config', 'user.name', 'Git Diffs Tests')
  await testGit(root, 'config', 'user.email', 'git-diffs@example.invalid')
}

describe('Git Diffs working-tree operations', () => {
  it('separates HEAD-to-index from index-to-worktree changes for the same file', async () => {
    const root = await makeRepository()
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'export const status = "staged"\n')
    await testGit(root, 'add', '--', 'feature.ts')
    await writeFile(join(root, 'feature.ts'), 'export const status = "unstaged"\n')
    const snapshot = await ready(target)
    expect(snapshot.staged.map((file) => file.path)).toEqual(['feature.ts'])
    expect(snapshot.changes.map((file) => file.path)).toEqual(['feature.ts'])
    const staged = await readGitDiff(
      target,
      { group: 'staged', path: 'feature.ts' },
      snapshot.revision,
    )
    const changes = await readGitDiff(
      target,
      { group: 'changes', path: 'feature.ts' },
      snapshot.revision,
    )
    expect(staged.patch).toContain('-export const status = "open"')
    expect(staged.patch).toContain('+export const status = "staged"')
    expect(staged.patch).not.toContain('"unstaged"')
    expect(changes.patch).toContain('-export const status = "staged"')
    expect(changes.patch).toContain('+export const status = "unstaged"')
  })

  it('discards only selected worktree edits, restores deletions and trashes untracked files', async () => {
    const target = await context(await makeRepository())
    const root = target.directory
    await writeFile(join(root, 'feature.ts'), 'staged\n')
    await writeFile(join(root, '[deleted].txt'), 'restore me\n')
    await testGit(root, 'add', '--', 'feature.ts', '[deleted].txt')
    await rm(join(root, '[deleted].txt'))
    await writeFile(join(root, 'feature.ts'), 'later edit\n')
    await writeFile(join(root, 'new.txt'), 'new')
    await writeFile(join(root, 'keep.txt'), 'keep')
    const { revision, stagedRevision } = await ready(target)
    trashItem.mockResolvedValueOnce(undefined)
    await mutateGit(target, {
      action: 'discard',
      revision,
      paths: ['feature.ts', '[deleted].txt', 'new.txt'],
    })
    expect(trashItem).toHaveBeenCalledWith(join(root, 'new.txt'))
    expect((await ready(target)).stagedRevision).toBe(stagedRevision)
    expect((await readFile(join(root, 'feature.ts'), 'utf8')).trim()).toBe('staged')
    expect((await readFile(join(root, '[deleted].txt'), 'utf8')).trim()).toBe('restore me')
    expect(await readFile(join(root, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('does not restore a deleted file over an untracked directory', async () => {
    const target = await context(await makeRepository())
    const path = join(target.directory, 'feature.ts')
    await rm(path)
    await mkdir(path)
    await writeFile(join(path, 'keep.txt'), 'keep')
    const { revision } = await ready(target)
    await expect(
      mutateGit(target, { action: 'discard', revision, paths: ['feature.ts'] }),
    ).rejects.toThrow(/cannot restore/i)
    expect(await readFile(join(path, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('rejects changed discard targets and never deletes a file when trash fails', async () => {
    const target = await context(await makeRepository())
    const file = join(target.directory, 'new.txt')
    await writeFile(file, 'keep')
    const { revision } = await ready(target)
    trashItem.mockRejectedValueOnce(new Error('unavailable'))
    const mutation = { action: 'discard' as const, revision, paths: ['new.txt'] }
    await expect(mutateGit(target, mutation)).rejects.toThrow(/trash/i)
    expect(await readFile(file, 'utf8')).toBe('keep')
    await testGit(target.directory, 'add', '--', 'new.txt')
    await writeFile(file, 'later')
    await expect(mutateGit(target, mutation)).rejects.toThrow(/changed/i)
    expect(await readFile(file, 'utf8')).toBe('later')
  })

  it('stages and unstages literal Unicode and bracket paths without touching another file', async () => {
    const root = await makeRepository()
    const target = await context(root)
    const path = '-文件 [one].txt'
    await writeFile(join(root, path), 'new content\n')
    await writeFile(join(root, 'feature.ts'), 'keep this unstaged\n')
    let snapshot = await ready(target)
    const diff = await readGitDiff(target, { group: 'changes', path }, snapshot.revision)
    expect(diff.patch).toContain('+new content')
    await mutateGit(target, { action: 'stage', revision: snapshot.revision, paths: [path] })
    snapshot = await ready(target)
    expect(snapshot.staged.map((file) => file.path)).toEqual([path])
    expect(snapshot.changes.map((file) => file.path)).toEqual(['feature.ts'])
    await mutateGit(target, { action: 'unstage', revision: snapshot.revision, paths: [path] })
    expect((await ready(target)).staged).toEqual([])
    expect(await readFile(join(root, path), 'utf8')).toBe('new content\n')
  })

  it('requires a new review if the membership of a whole-group operation changed', async () => {
    const root = await makeRepository()
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'reviewed change\n')
    const snapshot = await ready(target)
    await writeFile(join(root, 'new-file.txt'), 'not reviewed yet\n')
    await expect(
      mutateGit(target, {
        action: 'stage',
        revision: snapshot.revision,
        paths: ['feature.ts'],
        all: true,
      }),
    ).rejects.toThrow('Refresh and review')
    expect((await ready(target)).staged).toEqual([])
  })

  it('supports staging, unstaging and committing the first commit in an unborn repository', async () => {
    const root = await temporaryDirectory()
    await testGit(root, 'init', '--initial-branch=main', '--quiet')
    await identity(root)
    await writeFile(join(root, 'first.txt'), 'first\n')
    const target = await context(root)
    let snapshot = await ready(target)
    expect(snapshot.head).toBeNull()
    await expect(
      mutateGit(target, { action: 'commit', revision: snapshot.revision, message: 'empty' }),
    ).rejects.toThrow('Stage at least one')
    await mutateGit(target, { action: 'stage', revision: snapshot.revision, paths: ['first.txt'] })
    snapshot = await ready(target)
    expect(
      (await readGitDiff(target, { group: 'staged', path: 'first.txt' }, snapshot.revision)).patch,
    ).toContain('+first')
    await mutateGit(target, {
      action: 'unstage',
      revision: snapshot.revision,
      paths: ['first.txt'],
    })
    expect(await readFile(join(root, 'first.txt'), 'utf8')).toBe('first\n')
    snapshot = await ready(target)
    await mutateGit(target, { action: 'stage', revision: snapshot.revision, paths: ['first.txt'] })
    snapshot = await ready(target)
    await mutateGit(target, {
      action: 'commit',
      revision: snapshot.revision,
      message: 'Initial commit\n\nHuman-authored message.',
    })
    expect((await ready(target)).head).toMatch(/^[a-f0-9]{40,64}$/)
    expect(await testGit(root, 'log', '-1', '--format=%B')).toBe(
      'Initial commit\n\nHuman-authored message.',
    )
  })

  it('commits only staged content, preserves a later worktree edit, and does not run hooks or signing', async () => {
    const root = await makeRepository()
    await identity(root)
    const hooks = join(root, '.git', 'test-hooks')
    await mkdir(hooks)
    const hook = join(hooks, 'prepare-commit-msg')
    await writeFile(hook, '#!/bin/sh\nexit 1\n')
    await chmod(hook, 0o755)
    await testGit(root, 'config', 'core.hooksPath', hooks)
    await testGit(root, 'config', 'commit.gpgsign', 'true')
    await testGit(root, 'config', 'gpg.program', 'do-not-execute-a-signing-program')
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'staged version\n')
    await testGit(root, 'add', 'feature.ts')
    await writeFile(join(root, 'feature.ts'), 'keep the unstaged version\n')
    const snapshot = await ready(target)
    await mutateGit(target, {
      action: 'commit',
      revision: snapshot.revision,
      message: 'feat: 提交修改\n\nKeep this exact message.',
    })
    expect(await testGit(root, 'show', 'HEAD:feature.ts')).toBe('staged version')
    expect(await readFile(join(root, 'feature.ts'), 'utf8')).toBe('keep the unstaged version\n')
    expect(await testGit(root, 'log', '-1', '--format=%B')).toBe(
      'feat: 提交修改\n\nKeep this exact message.',
    )
    expect((await ready(target)).changes.map((file) => file.path)).toEqual(['feature.ts'])
  })

  it('allows staging, unstaging and stagedRevision commits while unrelated unstaged files change', async () => {
    const root = await makeRepository()
    await identity(root)
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'export const status = "user-change"\n')
    const initial = await ready(target)
    expect(initial.stagedRevision).toMatch(/^[a-f0-9]{64}$/)

    // Unrelated unstaged edit (e.g. from a running Agent) changes full revision, not feature.ts.
    await writeFile(join(root, 'agent-edit.ts'), 'export const agent = true\n')
    await mutateGit(target, {
      action: 'stage',
      revision: initial.revision,
      paths: ['feature.ts'],
    })
    const staged = await ready(target)
    expect(staged.staged.map((file) => file.path)).toEqual(['feature.ts'])

    // Another unrelated unstaged file changes full revision, while stagedRevision stays identical.
    await writeFile(join(root, 'agent-edit-2.ts'), 'export const agent = "updated"\n')
    const afterAgentEdit = await ready(target)
    expect(afterAgentEdit.revision).not.toBe(staged.revision)
    expect(afterAgentEdit.stagedRevision).toBe(staged.stagedRevision)

    await mutateGit(target, {
      action: 'commit',
      revision: staged.revision,
      stagedRevision: staged.stagedRevision,
      message: 'feat: commit while agent edits another file',
    })
    expect(await testGit(root, 'show', 'HEAD:feature.ts')).toBe(
      'export const status = "user-change"',
    )
    expect(await readFile(join(root, 'agent-edit-2.ts'), 'utf8')).toBe(
      'export const agent = "updated"\n',
    )

    // Still rejects commit if a staged file's index contents actually changed.
    await writeFile(join(root, 'feature.ts'), 'export const status = "staged-v1"\n')
    await testGit(root, 'add', 'feature.ts')
    const stagedV1 = await ready(target)
    await writeFile(join(root, 'feature.ts'), 'export const status = "staged-v2"\n')
    await testGit(root, 'add', 'feature.ts')
    const stagedV2 = await ready(target)
    expect(stagedV2.stagedRevision).not.toBe(stagedV1.stagedRevision)
    await expect(
      mutateGit(target, {
        action: 'commit',
        revision: stagedV1.revision,
        stagedRevision: stagedV1.stagedRevision,
        message: 'stale staged content',
      }),
    ).rejects.toThrow('staged snapshot changed')
  })

  it('rejects stale index contents even when the porcelain XY status has not changed', async () => {
    const root = await makeRepository()
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'first staged\n')
    await testGit(root, 'add', 'feature.ts')
    const before = await ready(target)
    await writeFile(join(root, 'feature.ts'), 'different staged\n')
    await testGit(root, 'add', 'feature.ts')
    const after = await ready(target)
    expect(after.staged).toEqual(before.staged)
    expect(after.revision).not.toBe(before.revision)
    await expect(
      mutateGit(target, { action: 'commit', revision: before.revision, message: 'stale' }),
    ).rejects.toThrow('staged snapshot changed')
    await expect(
      readGitDiff(target, { group: 'staged', path: 'feature.ts' }, before.revision),
    ).rejects.toThrow('staged snapshot changed')
  })

  it('keeps selected diff previews readable when unrelated files change, while rejecting selected-file or HEAD changes', async () => {
    const root = await makeRepository()
    await identity(root)
    const target = await context(root)
    const special = '-文件 [one].txt'
    await writeFile(join(root, 'feature.ts'), 'export const status = "selected-edit"\n')
    await writeFile(join(root, special), 'special path change\n')
    const snapshot = await ready(target)

    // Editing or creating unrelated files must not break reading the selected file's diff.
    await writeFile(join(root, 'unrelated-terminal-file.ts'), 'export const noisy = true\n')
    const featureDiff = await readGitDiff(
      target,
      { group: 'changes', path: 'feature.ts' },
      snapshot.revision,
    )
    expect(featureDiff.patch).toContain('+export const status = "selected-edit"')
    const specialDiff = await readGitDiff(
      target,
      { group: 'changes', path: special },
      snapshot.revision,
    )
    expect(specialDiff.patch).toContain('+special path change')

    // Advancing HEAD invalidates the earlier diff snapshot.
    await testGit(root, 'add', 'unrelated-terminal-file.ts')
    await testGit(root, 'commit', '--quiet', '-m', 'Advance HEAD in terminal')
    await expect(
      readGitDiff(target, { group: 'changes', path: 'feature.ts' }, snapshot.revision),
    ).rejects.toThrow('staged snapshot changed')
  })

  it('unstages both sides of a rename and preserves the renamed worktree file', async () => {
    const root = await makeRepository()
    await rename(join(root, 'feature.ts'), join(root, 'renamed.ts'))
    await testGit(root, 'add', '--all')
    const target = await context(root)
    const snapshot = await ready(target)
    expect(snapshot.staged).toMatchObject([
      { path: 'renamed.ts', previousPath: 'feature.ts', status: 'R' },
    ])
    const diff = await readGitDiff(
      target,
      { group: 'staged', path: 'renamed.ts' },
      snapshot.revision,
    )
    expect(diff.patch).toContain('rename from feature.ts')
    await mutateGit(target, {
      action: 'unstage',
      revision: snapshot.revision,
      paths: ['renamed.ts'],
    })
    expect((await ready(target)).staged).toEqual([])
    expect(await readFile(join(root, 'renamed.ts'), 'utf8')).toContain('"open"')
  })

  it('stages further edits to an indexed rename without including its old path', async () => {
    const root = await makeRepository()
    await rename(join(root, 'feature.ts'), join(root, 'renamed.ts'))
    await testGit(root, 'add', '--all')
    await writeFile(join(root, 'renamed.ts'), 'export const status = "updated after rename"\n')
    const target = await context(root)
    const snapshot = await ready(target)
    expect(snapshot.staged).toMatchObject([
      { path: 'renamed.ts', previousPath: 'feature.ts', status: 'R' },
    ])
    expect(snapshot.changes).toMatchObject([
      { path: 'renamed.ts', previousPath: null, status: 'M' },
    ])
    const diff = await readGitDiff(
      target,
      { group: 'changes', path: 'renamed.ts' },
      snapshot.revision,
    )
    expect(diff.patch).toContain('+export const status = "updated after rename"')
    await mutateGit(target, {
      action: 'stage',
      revision: snapshot.revision,
      paths: ['renamed.ts'],
    })
    expect((await ready(target)).changes).toEqual([])
    expect(await testGit(root, 'show', ':renamed.ts')).toContain('"updated after rename"')
  })

  it('keeps a copy origin out of the selected preview and preserves its staged changes on unstage', async () => {
    const root = await makeRepository()
    const original = await readFile(join(root, 'feature.ts'), 'utf8')
    await testGit(root, 'config', 'status.renames', 'copies')
    await writeFile(join(root, 'copied.ts'), original)
    await writeFile(join(root, 'feature.ts'), original + '// independently staged origin\n')
    await testGit(root, 'add', '--all')
    const target = await context(root)
    const snapshot = await ready(target)
    expect(snapshot.staged).toContainEqual({
      path: 'copied.ts',
      previousPath: 'feature.ts',
      status: 'C',
      conflicted: false,
    })
    const diff = await readGitDiff(
      target,
      { group: 'staged', path: 'copied.ts' },
      snapshot.revision,
    )
    expect(diff.patch).toContain('"open"')
    expect(diff.patch).not.toContain('independently staged origin')
    await mutateGit(target, {
      action: 'unstage',
      revision: snapshot.revision,
      paths: ['copied.ts'],
    })
    const after = await ready(target)
    expect(after.staged.map((file) => file.path)).toEqual(['feature.ts'])
    expect(await testGit(root, 'diff', '--cached', '--', 'feature.ts')).toContain(
      '+// independently staged origin',
    )
    expect(await readFile(join(root, 'copied.ts'), 'utf8')).toBe(original)
  })

  it('reports binary and bounded large previews explicitly', async () => {
    const root = await makeRepository()
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2, 0, 255]))
    await writeFile(join(root, 'large.txt'), 'large line\n'.repeat(10_000))
    const target = await context(root)
    const snapshot = await ready(target)
    expect(
      await readGitDiff(target, { group: 'changes', path: 'binary.bin' }, snapshot.revision),
    ).toMatchObject({ binary: true, limited: false })
    expect(
      await readGitDiff(target, { group: 'changes', path: 'large.txt' }, snapshot.revision),
    ).toMatchObject({ limited: true, patch: '' })
  })

  it('accepts the exact byte and line preview limits and rejects one beyond each', async () => {
    const root = await makeRepository()
    const target = await context(root)
    const path = 'bounded.txt'
    const selection = { group: 'changes' as const, path }
    await writeFile(join(root, path), 'x\n')
    const snapshot = await ready(target)
    const small = await readGitDiff(target, selection, snapshot.revision)
    const overhead = Buffer.byteLength(small.patch) - 2
    await writeFile(
      join(root, path),
      'x'.repeat(GIT_DIFF_LIMITS.previewBytes - overhead - 1) + '\n',
    )
    const atBytes = await readGitDiff(target, selection, snapshot.revision)
    expect(atBytes.limited).toBe(false)
    expect(Buffer.byteLength(atBytes.patch)).toBe(GIT_DIFF_LIMITS.previewBytes)
    await writeFile(join(root, path), 'x'.repeat(GIT_DIFF_LIMITS.previewBytes - overhead) + '\n')
    expect(await readGitDiff(target, selection, snapshot.revision)).toMatchObject({
      limited: true,
      patch: '',
    })
    const headerLines = small.patch.split('\n').length - 1
    await writeFile(join(root, path), 'x\n'.repeat(GIT_DIFF_LIMITS.previewLines - headerLines))
    const atLines = await readGitDiff(target, selection, snapshot.revision)
    expect(atLines.limited).toBe(false)
    expect(atLines.patch.split('\n')).toHaveLength(GIT_DIFF_LIMITS.previewLines)
    await writeFile(join(root, path), 'x\n'.repeat(GIT_DIFF_LIMITS.previewLines - headerLines + 1))
    expect(await readGitDiff(target, selection, snapshot.revision)).toMatchObject({
      limited: true,
      patch: '',
    })
  })

  it('accepts exactly 5,000 status paths per group without silently truncating the next', () => {
    const target: WorkbenchContext = {
      directory: process.cwd(),
      scope: { projectId: 'project', sourceId: 'source', directoryKey: 'directory' },
    }
    const output =
      '# branch.oid (initial)\0# branch.head main\0' +
      Array.from({ length: GIT_DIFF_LIMITS.files }, (_, index) => `? bounded-${index}.txt\0`).join(
        '',
      )
    expect(parseGitStatus(target, output).snapshot.changes).toHaveLength(GIT_DIFF_LIMITS.files)
    expect(() => parseGitStatus(target, output + '? extra.txt\0')).toThrow('5,000 files per group')
  })

  it('stages a batch larger than the Windows argv limit using literal NUL stdin pathspecs', async () => {
    const root = await makeRepository()
    const target = await context(root)
    const paths = Array.from(
      { length: 500 },
      (_, index) => `batch-${String(index).padStart(3, '0')}-${'x'.repeat(64)}.txt`,
    )
    expect(paths.join('\0').length).toBeGreaterThan(32_767)
    await Promise.all(paths.map((path) => writeFile(join(root, path), 'batch\n')))
    const snapshot = await ready(target)
    const command = vi.spyOn(projectFiles, 'runGit')
    await mutateGit(target, { action: 'stage', revision: snapshot.revision, paths })
    const staged = command.mock.calls.find((call) => call[1].includes('--pathspec-from-file=-'))
    expect(staged?.[2]?.input).toBe(paths.join('\0') + '\0')
    expect(staged?.[1].some((argument) => paths.includes(argument))).toBe(false)
    expect((await ready(target)).staged.map((file) => file.path)).toEqual(paths)
  })

  it('refuses writes while a Git merge is in progress', async () => {
    const root = await makeRepository()
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'updated\n')
    const snapshot = await ready(target)
    await writeFile(
      join(root, '.git', 'MERGE_HEAD'),
      (await testGit(root, 'rev-parse', 'HEAD')) + '\n',
    )
    await expect(
      mutateGit(target, {
        action: 'stage',
        revision: snapshot.revision,
        paths: ['feature.ts'],
      }),
    ).rejects.toThrow('current Git merge')
    expect(await testGit(root, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('does not overwrite or delete an external index lock', async () => {
    const root = await makeRepository()
    const target = await context(root)
    await writeFile(join(root, 'feature.ts'), 'updated\n')
    const snapshot = await ready(target)
    const lock = join(root, '.git', 'index.lock')
    await writeFile(lock, 'another Git process')
    await expect(
      mutateGit(target, { action: 'stage', revision: snapshot.revision, paths: ['feature.ts'] }),
    ).rejects.toThrow('index.lock')
    expect(await readFile(lock, 'utf8')).toBe('another Git process')
  })

  it('rejects unknown paths, Git metadata and empty commit messages', async () => {
    const root = await makeRepository()
    const target = await context(root)
    const snapshot = await ready(target)
    await expect(
      mutateGit(target, { action: 'stage', revision: snapshot.revision, paths: ['../outside'] }),
    ).rejects.toThrow('selected files changed')
    await expect(
      readGitDiff(target, { group: 'changes', path: '.git/config' }, snapshot.revision),
    ).rejects.toThrow('no longer')
    await expect(
      mutateGit(target, { action: 'commit', revision: snapshot.revision, message: ' \n ' }),
    ).rejects.toThrow()
    expect(() => parseGitStatus(target, '? .git/config\0')).toThrow('inside the selected')
  })

  it('distinguishes a missing Git executable from a non-repository folder and actual Git errors', async () => {
    const root = await ordinaryFolder()
    const target = await context(root)
    expect(await readGitSnapshot(target)).toMatchObject({ state: 'not-repository' })
    vi.spyOn(projectFiles, 'runGit').mockRejectedValueOnce(
      Object.assign(new Error('missing'), { code: 'ENOENT' }),
    )
    expect(await readGitSnapshot(target)).toMatchObject({ state: 'missing-git' })
    vi.spyOn(projectFiles, 'runGit').mockRejectedValueOnce(
      Object.assign(new Error('dubious ownership'), { code: 128, stderr: 'dubious ownership' }),
    )
    await expect(readGitSnapshot(target)).rejects.toThrow('dubious ownership')
  })

  it('still opens an ordinary folder and indexes files when Git is not installed', async () => {
    const root = await ordinaryFolder()
    await writeFile(join(root, 'file.txt'), 'offline\n')
    vi.stubEnv('PATH', '')
    expect(await inspectWorkspace(root)).toMatchObject({ repositoryPath: null, head: null })
    expect((await projectFiles.inspectProject(root)).files).toContainEqual({
      path: 'file.txt',
      size: 8,
    })
  })
})
