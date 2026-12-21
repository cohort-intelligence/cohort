import { lstat, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  errorMessage,
  type GitBranch,
  type GitWorktree,
  type SourceWorkspace,
  type WorkspaceBase,
} from '../../shared/contracts'
import { CHECKOUT_CONFLICT_PREFIX } from '../../shared/project-workspace'
import { baseGitArguments, gitEnvironment } from './git-safety'
import { git, hasErrorCode, isWithin, runGit } from './project-files'

export interface WorkspaceInspection {
  path: string
  repositoryPath: string | null
  branch: string | null
  head: string | null
  operation: string | null
}

export function pathIdentity(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

export async function verifyGitWorktreeRoot(directory: string): Promise<void> {
  const root = await runGit(directory, ['rev-parse', '--show-toplevel'], {
    env: { ...gitEnvironment(), LC_ALL: 'C' },
    safeArgs: baseGitArguments(),
  })
  if (pathIdentity(await realpath(root.trim())) !== pathIdentity(directory))
    throw new Error('The Git working directory changed. Refresh the selected source workspace.')
}

export function repositoryId(
  workspace: Pick<WorkspaceInspection, 'path' | 'repositoryPath'>,
): string {
  return createHash('sha256')
    .update(workspace.repositoryPath ? 'git\0' : 'directory\0')
    .update(pathIdentity(workspace.repositoryPath ?? workspace.path))
    .digest('hex')
}

async function optionalGit(
  root: string,
  absentCode: number,
  ...args: string[]
): Promise<string | null> {
  try {
    return (await git(root, ...args)).trim() || null
  } catch (error) {
    if (hasErrorCode(error, absentCode) || hasErrorCode(error, 'ENOENT')) return null
    throw error
  }
}

export async function inspectWorkspace(directory: string): Promise<WorkspaceInspection> {
  const path = await realpath(directory)
  const inside = await optionalGit(path, 128, 'rev-parse', '--is-inside-work-tree')
  if (inside !== 'true') {
    return { path, repositoryPath: null, branch: null, head: null, operation: null }
  }
  const [root, common, gitDirectory, branch, head] = await Promise.all([
    git(path, 'rev-parse', '--show-toplevel'),
    git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    git(path, 'rev-parse', '--absolute-git-dir'),
    optionalGit(path, 1, 'symbolic-ref', '--quiet', 'HEAD'),
    optionalGit(path, 128, 'rev-parse', '--verify', 'HEAD'),
  ])
  const markers = [
    ['MERGE_HEAD', 'merge'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase / am'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['sequencer', 'sequencer'],
    ['BISECT_LOG', 'bisect'],
  ] as const
  const operations = await Promise.all(
    markers.map(async ([marker, name]) => {
      try {
        await lstat(join(gitDirectory.trim(), marker))
        return name
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) return null
        throw error
      }
    }),
  )
  return {
    path: await realpath(root.trim()),
    repositoryPath: await realpath(common.trim()),
    branch: branch?.startsWith('refs/heads/') ? branch.slice(11) : branch,
    head,
    operation: operations.find((value) => value !== null) ?? null,
  }
}

export function parseWorktrees(output: string): GitWorktree[] {
  return output
    .split('\0\0')
    .filter(Boolean)
    .flatMap((record, index) => {
      const fields = record.split('\0')
      const path = fields.find((field) => field.startsWith('worktree '))?.slice(9)
      if (!path || fields.includes('bare')) return []
      const value = (key: string): string | null => {
        const field = fields.find((field) => field === key || field.startsWith(`${key} `))
        return field === undefined ? null : field.slice(key.length).trim()
      }
      const branch = value('branch')
      const head = value('HEAD')
      return [
        {
          path: resolve(path),
          branch: branch?.startsWith('refs/heads/') ? branch.slice(11) : null,
          head: head && !/^0+$/.test(head) ? head : null,
          main: index === 0,
          locked: value('locked'),
          prunable: value('prunable'),
        },
      ]
    })
}

export async function listRepositoryWorkspaces(root: string): Promise<{
  worktrees: GitWorktree[]
  branches: GitBranch[]
}> {
  const [trees, refs] = await Promise.all([
    git(root, 'worktree', 'list', '--porcelain', '-z'),
    git(root, 'for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads/'),
  ])
  const worktrees = await Promise.all(
    parseWorktrees(trees).map(async (tree) => {
      try {
        return { ...tree, path: await realpath(tree.path) }
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) return tree
        throw error
      }
    }),
  )
  const branches = refs
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, head] = line.split('\0')
      if (!ref?.startsWith('refs/heads/') || !head) throw new Error('Invalid Git branch metadata.')
      return { name: ref.slice(11), head }
    })
  return { worktrees, branches }
}

export async function repositoryWorkspace(
  root: string,
  repositoryPath: string | null,
  path: string,
): Promise<WorkspaceInspection> {
  if (!repositoryPath) throw new Error('This project is not a Git working tree.')
  const { worktrees } = await listRepositoryWorkspaces(root)
  const tree = worktrees.find((tree) => pathIdentity(tree.path) === pathIdentity(resolve(path)))
  if (!tree)
    throw new Error('This directory is not a worktree of this project. Refresh the workspace list.')
  if (tree.prunable !== null)
    throw new Error(`This worktree is unavailable: ${tree.path}. Repair it with Git first.`)
  const workspace = await inspectWorkspace(tree.path)
  if (pathIdentity(workspace.repositoryPath ?? '') !== pathIdentity(repositoryPath)) {
    throw new Error('The directory no longer belongs to this project repository.')
  }
  return workspace
}

export async function resolveWorkspaceBase(root: string, base: WorkspaceBase): Promise<string> {
  const current = await inspectWorkspace(root)
  if (!current.repositoryPath) throw new Error('Creating branches requires a Git repository.')
  let head: string | null
  if (base.kind === 'worktree') {
    head = (await repositoryWorkspace(root, current.repositoryPath, base.value)).head
  } else {
    const { branches } = await listRepositoryWorkspaces(root)
    head = branches.find((branch) => branch.name === base.value)?.head ?? null
  }
  if (!head || head !== base.head) {
    throw new Error(
      'The selected base changed or has no commit. Refresh and choose its current commit.',
    )
  }
  return head
}

export async function validateBranchName(root: string, name: string): Promise<void> {
  if (name.startsWith('-') || name === 'HEAD') throw new Error('Choose a valid local branch name.')
  await git(root, 'check-ref-format', `refs/heads/${name}`)
}

function gitStderr(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
    ? error.stderr
    : ''
}

function formatCheckoutFailure(error: unknown, force: boolean): unknown {
  if (force) return error
  const stderr = gitStderr(error)
  const combined = `${errorMessage(error)}\n${stderr}`
  if (!/local changes to the following files would be overwritten/i.test(combined)) return error
  const files = stderr
    .split(/\r?\n/)
    .filter((line) => /^\s+\S/.test(line))
    .map((line) => line.trim())
    .slice(0, 8)
  const list = files.length ? `: ${files.join(', ')}` : ''
  return new Error(
    `${CHECKOUT_CONFLICT_PREFIX}${list}. Force checkout to discard conflicting local changes, or close this dialog to commit or stash them first.`,
  )
}

export async function runCheckoutSwitch(
  root: string,
  args: string[],
  force = false,
): Promise<void> {
  const flags = force
    ? ['switch', '--no-guess', '--force', '--no-overwrite-ignore', ...args]
    : ['switch', '--no-guess', '--no-overwrite-ignore', ...args]
  for (let attempt = 0; ; attempt++) {
    try {
      await git(root, ...flags)
      return
    } catch (error) {
      const stderr = gitStderr(error)
      if (attempt < 4 && `${String(error)}\n${stderr}`.includes('index.lock')) {
        await new Promise<void>((resolve) => setTimeout(resolve, 75))
        continue
      }
      throw formatCheckoutFailure(error, force)
    }
  }
}

export async function requireSwitchable(
  root: string,
  expected: Pick<SourceWorkspace, 'path' | 'branch' | 'head'>,
): Promise<WorkspaceInspection> {
  const current = await inspectWorkspace(root)
  if (
    pathIdentity(current.path) !== pathIdentity(expected.path) ||
    current.branch !== expected.branch ||
    current.head !== expected.head
  ) {
    throw new Error('The target working directory changed. Refresh before switching branches.')
  }
  if (current.operation)
    throw new Error(
      `Finish or abort the current Git ${current.operation} before switching branches.`,
    )
  return current
}

export async function switchWorkspaceBranch(
  root: string,
  branch: string,
  force = false,
): Promise<void> {
  const { branches, worktrees } = await listRepositoryWorkspaces(root)
  if (!branches.some((item) => item.name === branch))
    throw new Error('Choose an existing local branch.')
  const occupied = worktrees.find(
    (tree) => tree.branch === branch && pathIdentity(tree.path) !== pathIdentity(root),
  )
  if (occupied)
    throw new Error(
      `Branch "${branch}" is already checked out at ${occupied.path}. Open that worktree instead.`,
    )
  await runCheckoutSwitch(root, ['--', branch], force)
}

export async function worktreeDestination(path: string, forbidden: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Choose an absolute path for the new worktree.')
  let ancestor = resolve(path)
  const suffix: string[] = []
  while (true) {
    try {
      const canonical = await realpath(ancestor)
      if (!suffix.length) throw new Error('The destination already exists. Choose a new directory.')
      const destination = resolve(canonical, ...suffix.reverse())
      if (forbidden.some((root) => isWithin(root, destination) || isWithin(destination, root))) {
        throw new Error(
          'Create the worktree outside existing worktrees and cohort application data.',
        )
      }
      return destination
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
      const parent = dirname(ancestor)
      if (parent === ancestor) throw error
      suffix.push(
        ancestor.slice(parent.length + (parent.endsWith('/') || parent.endsWith('\\') ? 0 : 1)),
      )
      ancestor = parent
    }
  }
}
