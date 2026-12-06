import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import {
  inspectWorkspace,
  listRepositoryWorkspaces,
  parseWorktrees,
  repositoryId,
  repositoryWorkspace,
  requireSwitchable,
  resolveWorkspaceBase,
  switchWorkspaceBranch,
  validateBranchName,
  worktreeDestination,
} from '../../../src/main/projects/source-workspaces'

async function commit(root: string): Promise<void> {
  await testGit(
    root,
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Workspace fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
}

const externalDirectories: string[] = []
afterEach(async () => {
  await Promise.all(
    externalDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

describe('source workspaces', () => {
  it('identifies main and linked worktrees by Git metadata, including paths with spaces', async () => {
    const root = await makeRepository()
    const path = join(await temporaryDirectory(), 'linked tree')
    await testGit(root, 'worktree', 'add', '-b', 'feature/linked', path, 'main')
    const source = await inspectWorkspace(root)
    const linked = await inspectWorkspace(path)
    expect(repositoryId(linked)).toBe(repositoryId(source))
    expect(linked).toMatchObject({
      path,
      branch: 'feature/linked',
      head: source.head,
      repositoryPath: source.repositoryPath,
    })
    const { worktrees, branches } = await listRepositoryWorkspaces(path)
    expect(worktrees).toEqual([
      { path: root, branch: 'main', head: source.head, main: true, locked: null, prunable: null },
      {
        path,
        branch: 'feature/linked',
        head: source.head,
        main: false,
        locked: null,
        prunable: null,
      },
    ])
    expect(branches.map((branch) => branch.name)).toEqual(['feature/linked', 'main'])
    await expect(repositoryWorkspace(root, source.repositoryPath, path)).resolves.toEqual(linked)
  })

  it('parses locked, prunable, detached and newline-containing paths without inventing branches', () => {
    expect(
      parseWorktrees(
        'worktree /repo\0HEAD abc\0branch refs/heads/main\0\0' +
          'worktree /linked\nfolder\0HEAD def\0detached\0locked\0prunable missing directory\0\0',
      ),
    ).toEqual([
      {
        path: resolve('/repo'),
        head: 'abc',
        branch: 'main',
        main: true,
        locked: null,
        prunable: null,
      },
      {
        path: resolve('/linked\nfolder'),
        head: 'def',
        branch: null,
        main: false,
        locked: '',
        prunable: 'missing directory',
      },
    ])
  })

  it('keeps repository settings out of source changes without exempting any project files', async () => {
    const root = await makeRepository()
    await testGit(root, 'branch', 'topic')
    const expected = await inspectWorkspace(root)
    const store = new SettingsStore(await temporaryDirectory())
    const id = repositoryId(expected)
    await store.repository(id)
    const content = await readFile(store.paths.team(id), 'utf8')
    expect(await testGit(root, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    await requireSwitchable(root, expected)
    await switchWorkspaceBranch(root, 'topic')
    expect(await readFile(store.paths.team(id), 'utf8')).toBe(content)
    await mkdir(join(root, '.cohort'))
    await writeFile(join(root, '.cohort', 'settings.yaml'), 'user-owned file\n')
    expect(await testGit(root, 'status', '--porcelain', '--untracked-files=all')).toContain(
      '.cohort/settings.yaml',
    )
  })

  it('normalizes repository identity without merging independent clones or non-Git directories', () => {
    const primary = { path: resolve('primary'), repositoryPath: resolve('primary', '.git') }
    expect(repositoryId(primary)).toMatch(/^[a-f0-9]{64}$/)
    expect(repositoryId({ ...primary, path: resolve('worktree') })).toBe(repositoryId(primary))
    expect(repositoryId({ path: primary.path, repositoryPath: null })).not.toBe(
      repositoryId(primary),
    )
    expect(
      repositoryId({ path: resolve('clone'), repositoryPath: resolve('clone', '.git') }),
    ).not.toBe(repositoryId(primary))
    if (process.platform === 'win32')
      expect(
        repositoryId({ ...primary, repositoryPath: primary.repositoryPath.toUpperCase() }),
      ).toBe(repositoryId(primary))
  })

  it('automatically carries non-conflicting dirty files and preserves the index and untracked contents', async () => {
    const root = await makeRepository()
    await testGit(root, 'branch', 'topic')
    const expected = await inspectWorkspace(root)
    await writeFile(join(root, 'feature.ts'), 'local staged contents\n')
    await testGit(root, 'add', 'feature.ts')
    await writeFile(join(root, 'notes.txt'), 'untracked notes\n')
    await requireSwitchable(root, expected)
    await switchWorkspaceBranch(root, 'topic')
    expect((await inspectWorkspace(root)).branch).toBe('topic')
    expect(await testGit(root, 'show', ':feature.ts')).toBe('local staged contents')
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('untracked notes\n')
  })

  it('does not overwrite conflicting tracked changes unless forced', async () => {
    const root = await makeRepository()
    await testGit(root, 'switch', '-c', 'other')
    await writeFile(join(root, 'feature.ts'), 'other branch\n')
    await testGit(root, 'add', '.')
    await commit(root)
    await testGit(root, 'switch', 'main')
    await writeFile(join(root, 'feature.ts'), 'my local edits\n')
    await expect(switchWorkspaceBranch(root, 'other')).rejects.toThrow(
      /Conflicting local changes prevented checkout.*feature\.ts/,
    )
    expect((await inspectWorkspace(root)).branch).toBe('main')
    expect(await readFile(join(root, 'feature.ts'), 'utf8')).toBe('my local edits\n')
    await switchWorkspaceBranch(root, 'other', true)
    expect((await inspectWorkspace(root)).branch).toBe('other')
    expect(await readFile(join(root, 'feature.ts'), 'utf8')).toBe('other branch\n')
  })

  it('protects ignored local files that Git would otherwise overwrite during checkout', async () => {
    const root = await makeRepository()
    await testGit(root, 'switch', '-c', 'tracked-output')
    await mkdir(join(root, 'dist'))
    await writeFile(join(root, 'dist', 'local.txt'), 'tracked output\n')
    await testGit(root, 'add', '--force', 'dist/local.txt')
    await commit(root)
    await testGit(root, 'switch', 'main')
    await mkdir(join(root, 'dist'), { recursive: true })
    await writeFile(join(root, 'dist', 'local.txt'), 'important ignored data\n')
    await expect(switchWorkspaceBranch(root, 'tracked-output')).rejects.toThrow()
    expect((await inspectWorkspace(root)).branch).toBe('main')
    expect(await readFile(join(root, 'dist', 'local.txt'), 'utf8')).toBe('important ignored data\n')
  })

  it('refuses occupied branches, stale expectations and in-progress Git operations', async () => {
    const root = await makeRepository()
    const path = join(await temporaryDirectory(), 'linked')
    await testGit(root, 'worktree', 'add', '-b', 'occupied', path)
    await expect(switchWorkspaceBranch(root, 'occupied')).rejects.toThrow(/Open that worktree/)
    const source = await inspectWorkspace(root)
    await expect(requireSwitchable(root, { ...source, branch: 'stale' })).rejects.toThrow(/changed/)
    await writeFile(join(root, '.git', 'MERGE_HEAD'), source.head!)
    expect((await inspectWorkspace(root)).operation).toBe('merge')
    await expect(requireSwitchable(root, source)).rejects.toThrow(/Git merge/)
  })

  it('uses only the committed worktree HEAD as a base and rejects changed or foreign bases', async () => {
    const root = await makeRepository()
    const workspace = await inspectWorkspace(root)
    await writeFile(join(root, 'feature.ts'), 'uncommitted contents\n')
    expect(
      await resolveWorkspaceBase(root, { kind: 'worktree', value: root, head: workspace.head! }),
    ).toBe(workspace.head)
    await expect(
      resolveWorkspaceBase(root, { kind: 'branch', value: 'main', head: 'stale' }),
    ).rejects.toThrow(/base changed/)
    const foreign = await makeRepository()
    await expect(repositoryWorkspace(foreign, workspace.repositoryPath, foreign)).rejects.toThrow(
      /no longer belongs/,
    )
  })

  it('does not allow creation inside source or data folders, existing directories, or invalid branch names', async () => {
    const root = await makeRepository()
    const data = await temporaryDirectory()
    const parent = await temporaryDirectory()
    await expect(worktreeDestination(join(root, 'nested'), [root, data])).rejects.toThrow(/outside/)
    await expect(worktreeDestination(join(data, 'nested'), [root, data])).rejects.toThrow(/outside/)
    await expect(worktreeDestination(parent, [root, data])).rejects.toThrow(/already exists/)
    await expect(worktreeDestination('relative-path', [root])).rejects.toThrow(/absolute/)
    await expect(worktreeDestination(join(parent, 'new folder'), [root, data])).resolves.toBe(
      join(parent, 'new folder'),
    )
    await expect(validateBranchName(root, '-unsafe')).rejects.toThrow()
    await expect(validateBranchName(root, 'bad..name')).rejects.toThrow()
    await expect(validateBranchName(root, 'feature/new')).resolves.toBeUndefined()
  })

  it('distinguishes unborn, detached and non-Git directories', async () => {
    const root = await makeRepository()
    const head = await testGit(root, 'rev-parse', 'HEAD')
    await testGit(root, 'switch', '--detach', head)
    expect(await inspectWorkspace(root)).toMatchObject({ head, branch: null })
    const unborn = await temporaryDirectory()
    await testGit(unborn, 'init', '--initial-branch=main')
    expect(await inspectWorkspace(unborn)).toMatchObject({ head: null, branch: 'main' })
    const nonGit = await realpath(await mkdtemp(join(tmpdir(), 'cohort-non-git-')))
    externalDirectories.push(nonGit)
    expect(await inspectWorkspace(nonGit)).toMatchObject({
      head: null,
      branch: null,
      repositoryPath: null,
    })
  })
})
