import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  GIT_DIFF_LIMITS,
  gitMutationSchema,
  type GitChange,
  type GitDiff,
  type GitMutation,
  type GitReadySnapshot,
  type GitSelection,
  type GitSnapshot,
} from '../../shared/git-diffs'
import type { WorkbenchContext } from '../../shared/workbench'
import { gitEnvironment } from './git-safety'
import { hasErrorCode, isWithin, runGit } from './project-files'
import { inspectWorkspace, pathIdentity } from './source-workspaces'

const execute = promisify(execFile)

function assertPath(root: string, path: string): void {
  if (
    !path ||
    path.includes('\0') ||
    isAbsolute(path) ||
    !isWithin(root, resolve(root, path)) ||
    path.split(/[\\/]/).some((part) => part.toLowerCase() === '.git')
  )
    throw new Error('Choose a changed file inside the selected Git working directory.')
}

export function parseGitSnapshot(context: WorkbenchContext, output: string): GitReadySnapshot {
  let branch: string | null = null
  let head: string | null = null
  const staged: GitChange[] = []
  const changes: GitChange[] = []
  const stagedFingerprint: string[] = []
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    if (record.startsWith('# branch.oid ')) {
      const value = record.slice(13)
      head = value === '(initial)' ? null : value
      continue
    }
    if (record.startsWith('# branch.head ')) {
      const value = record.slice(14)
      branch = value === '(detached)' ? null : value
      continue
    }
    if (record.startsWith('# ')) continue
    if (record.startsWith('? ')) {
      const path = record.slice(2)
      assertPath(context.directory, path)
      changes.push({ path, previousPath: null, status: '?', conflicted: false })
      continue
    }
    const fields = record.split(' ')
    const type = fields[0]
    const code = fields[1]
    const offset = type === '1' ? 8 : type === '2' ? 9 : type === 'u' ? 10 : 0
    if (!offset || !code || !/^[.MADRCUT]{2}$/.test(code) || fields.length <= offset)
      throw new Error('Git returned an unsupported status entry. Refresh and try again.')
    const path = fields.slice(offset).join(' ')
    const previousPath = type === '2' ? records[++index] : null
    assertPath(context.directory, path)
    if (type === '2' && !previousPath) throw new Error('Git returned an incomplete rename entry.')
    if (previousPath) assertPath(context.directory, previousPath)
    if (type === 'u') {
      stagedFingerprint.push(record)
      changes.push({ path, previousPath: null, status: 'U', conflicted: true })
      continue
    }
    if (code[0] !== '.') {
      const origin = code[0] === 'R' || code[0] === 'C' ? (previousPath ?? null) : null
      stagedFingerprint.push(
        `${type}\t${code[0]}\t${fields[4] ?? ''}\t${fields[7] ?? ''}\t${path}\t${origin ?? ''}`,
      )
      staged.push({
        path,
        previousPath: origin,
        status: code[0]!,
        conflicted: false,
      })
    }
    if (code[1] !== '.')
      changes.push({
        path,
        previousPath: code[1] === 'R' || code[1] === 'C' ? (previousPath ?? null) : null,
        status: code[1]!,
        conflicted: false,
      })
  }
  if (staged.length > GIT_DIFF_LIMITS.files || changes.length > GIT_DIFF_LIMITS.files)
    throw new Error(
      'Git Diffs supports up to 5,000 files per group. Narrow the changes using Git in Terminal.',
    )
  const stagedRevision = createHash('sha256')
    .update(`${branch ?? ''}\0${head ?? ''}\0${stagedFingerprint.join('\0')}`)
    .digest('hex')
  return {
    ...context,
    state: 'ready',
    branch,
    head,
    revision: createHash('sha256').update(output).digest('hex'),
    stagedRevision,
    staged,
    changes,
  }
}

function standardError(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
    ? error.stderr
    : ''
}

export async function readGitSnapshot(context: WorkbenchContext): Promise<GitSnapshot> {
  try {
    const root = await runGit(context.directory, ['rev-parse', '--show-toplevel'], {
      env: { ...gitEnvironment(), LC_ALL: 'C' },
    })
    if (pathIdentity(await realpath(root.trim())) !== pathIdentity(context.directory))
      throw new Error('The Git working directory changed. Refresh the selected source workspace.')
    const output = await runGit(
      context.directory,
      ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
      { maxBuffer: 8 * 1024 * 1024, env: { ...gitEnvironment(), LC_ALL: 'C' } },
    )
    return parseGitSnapshot(context, output)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return { ...context, state: 'missing-git' }
    if (hasErrorCode(error, 128) && /not a git repository/i.test(standardError(error)))
      return { ...context, state: 'not-repository' }
    throw error
  }
}

function isTransientIndexLock(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const text = `${message}\n${standardError(error)}`
  return text.includes('index.lock') && text.includes('File exists')
}

async function runGitMutation(
  directory: string,
  args: string[],
  options?: Parameters<typeof runGit>[2],
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runGit(directory, args, options)
    } catch (error) {
      if (attempt >= 3 || !isTransientIndexLock(error)) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function readySnapshot(context: WorkbenchContext): Promise<GitReadySnapshot> {
  const snapshot = await readGitSnapshot(context)
  if (snapshot.state === 'missing-git')
    throw new Error('Install Git before changing this repository.')
  if (snapshot.state === 'not-repository')
    throw new Error('This directory is not a Git repository.')
  return snapshot
}

async function currentSnapshot(
  context: WorkbenchContext,
  revision: string,
): Promise<GitReadySnapshot> {
  const snapshot = await readySnapshot(context)
  if (snapshot.revision !== revision)
    throw new Error(
      'Git changes or the staged snapshot changed. Refresh and review them before trying again.',
    )
  return snapshot
}

async function currentStagedSnapshot(
  context: WorkbenchContext,
  revision: string,
  stagedRevision?: string,
): Promise<GitReadySnapshot> {
  const snapshot = await readySnapshot(context)
  const matches = stagedRevision
    ? snapshot.stagedRevision === stagedRevision
    : snapshot.revision === revision
  if (!matches)
    throw new Error(
      'Git changes or the staged snapshot changed. Refresh and review them before trying again.',
    )
  return snapshot
}

export async function readGitDiff(
  context: WorkbenchContext,
  selection: GitSelection,
  revision: string,
): Promise<GitDiff> {
  const snapshot = await currentSnapshot(context, revision)
  const change = snapshot[selection.group].find((item) => item.path === selection.path)
  if (!change)
    throw new Error('This file is no longer in the selected Git group. Refresh the list.')
  const args = [
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--unified=3',
  ]
  if (selection.group === 'staged') args.push('--cached')
  const untracked = change.status === '?'
  if (untracked) args.push('--no-index')
  args.push('--')
  if (untracked) args.push(process.platform === 'win32' ? 'NUL' : devNull)
  if (change.status === 'R' && change.previousPath) args.push(change.previousPath)
  args.push(change.path)
  let patch: string
  let limited = false
  try {
    patch = await runGit(context.directory, args, { maxBuffer: GIT_DIFF_LIMITS.previewBytes })
  } catch (error) {
    if (
      untracked &&
      hasErrorCode(error, 1) &&
      typeof error === 'object' &&
      error !== null &&
      'stdout' in error &&
      typeof error.stdout === 'string'
    )
      patch = error.stdout
    else if (hasErrorCode(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) {
      patch = ''
      limited = true
    } else throw error
  }
  if (patch.split('\n').length > GIT_DIFF_LIMITS.previewLines) {
    patch = ''
    limited = true
  }
  await currentSnapshot(context, revision)
  return {
    scope: context.scope,
    selection,
    revision,
    patch,
    binary: /^Binary files .+ differ$/m.test(patch),
    limited,
  }
}

async function commitIdentity(root: string): Promise<NodeJS.ProcessEnv> {
  const env = gitEnvironment()
  delete env.GIT_CONFIG_GLOBAL
  delete env.GIT_CONFIG_SYSTEM
  delete env.GIT_CONFIG_NOSYSTEM
  const identities = await Promise.all(
    ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map(async (name) => {
      const { stdout } = await execute('git', ['--no-pager', 'var', name], {
        cwd: root,
        env,
        timeout: 30_000,
        maxBuffer: 64 * 1024,
      })
      const match = /^(.*) <([^<>]+)> \d+ [+-]\d{4}\r?\n?$/.exec(stdout)
      if (!match) throw new Error('Configure Git user.name and user.email before committing.')
      return [match[1]!, match[2]!] as const
    }),
  )
  const [author, committer] = identities
  if (!author || !committer)
    throw new Error('Git author and committer identity could not be resolved.')
  return {
    ...gitEnvironment(),
    GIT_AUTHOR_NAME: author[0],
    GIT_AUTHOR_EMAIL: author[1],
    GIT_COMMITTER_NAME: committer[0],
    GIT_COMMITTER_EMAIL: committer[1],
  }
}

export async function mutateGit(
  context: WorkbenchContext,
  input: GitMutation,
  validate: () => void = () => {},
): Promise<void> {
  const mutation = gitMutationSchema.parse(input)
  const snapshot =
    mutation.action === 'commit'
      ? await currentStagedSnapshot(context, mutation.revision, mutation.stagedRevision)
      : await readySnapshot(context)
  const inspection = await inspectWorkspace(context.directory)
  if (inspection.operation)
    throw new Error(`Finish or abort the current Git ${inspection.operation} in Terminal first.`)
  if (snapshot.changes.some((change) => change.conflicted))
    throw new Error(
      'Resolve the merge conflicts in Terminal or your editor before changing Git state here.',
    )
  if (
    pathIdentity(inspection.path) !== pathIdentity(context.directory) ||
    inspection.head !== snapshot.head ||
    inspection.branch !== snapshot.branch
  )
    throw new Error('The Git branch or HEAD changed. Refresh before trying again.')
  if (mutation.action === 'commit') {
    if (!snapshot.staged.length) throw new Error('Stage at least one change before committing.')
    const env = await commitIdentity(context.directory)
    await currentStagedSnapshot(context, mutation.revision, mutation.stagedRevision)
    validate()
    await runGitMutation(
      context.directory,
      [
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--no-verify',
        '--no-gpg-sign',
        '--cleanup=verbatim',
        '--file=-',
      ],
      { env, input: mutation.message, maxBuffer: 1024 * 1024 },
    )
    return
  }
  const group = mutation.action === 'stage' ? snapshot.changes : snapshot.staged
  const paths = new Set<string>()
  for (const path of mutation.paths) {
    const change = group.find((item) => item.path === path)
    if (!change) throw new Error('The selected files changed. Refresh before staging or unstaging.')
    paths.add(change.path)
    if (change.status === 'R' && change.previousPath) paths.add(change.previousPath)
  }
  validate()
  const args =
    mutation.action === 'stage'
      ? ['add', '--all']
      : snapshot.head
        ? ['restore', '--staged', '--source=HEAD']
        : ['rm', '--cached', '--force', '--ignore-unmatch']
  await runGitMutation(
    context.directory,
    ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'],
    { input: [...paths].join('\0') + '\0' },
  )
}
