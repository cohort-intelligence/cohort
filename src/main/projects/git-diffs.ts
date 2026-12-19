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
import { baseGitArguments, gitArguments, gitEnvironment } from './git-safety'
import { hasErrorCode, isWithin, runGit } from './project-files'
import { inspectWorkspace, pathIdentity } from './source-workspaces'

const execute = promisify(execFile)
const MAX_CACHED_SNAPSHOTS = 32

interface CachedSnapshotEntry {
  change: GitChange
  fingerprint: string
  statusPaths: string[]
}

interface CachedSnapshot {
  branch: string | null
  head: string | null
  entries: Map<string, CachedSnapshotEntry>
}

const snapshotCache = new Map<string, CachedSnapshot>()

function entryKey(group: GitSelection['group'], path: string): string {
  return `${group}\0${path}`
}

function cacheKey(directory: string, revision: string): string {
  return `${pathIdentity(directory)}\0${revision}`
}

function rememberSnapshot(directory: string, revision: string, entry: CachedSnapshot): void {
  const key = cacheKey(directory, revision)
  snapshotCache.delete(key)
  snapshotCache.set(key, entry)
  if (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
    const oldest = snapshotCache.keys().next().value
    if (oldest !== undefined) snapshotCache.delete(oldest)
  }
}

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

interface ParsedGitSnapshot {
  snapshot: GitReadySnapshot
  entries: Map<string, CachedSnapshotEntry>
}

function parseGitSnapshotInternal(context: WorkbenchContext, output: string): ParsedGitSnapshot {
  let branch: string | null = null
  let head: string | null = null
  let upstream: GitReadySnapshot['upstream']
  const staged: GitChange[] = []
  const changes: GitChange[] = []
  const stagedFingerprint: string[] = []
  const entries = new Map<string, CachedSnapshotEntry>()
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
    if (record.startsWith('# branch.upstream ')) {
      upstream = { name: record.slice(18), ahead: null, behind: null }
      continue
    }
    if (upstream && record.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
      const ahead = Number(counts?.[1])
      const behind = Number(counts?.[2])
      if (Number.isSafeInteger(ahead) && Number.isSafeInteger(behind))
        upstream = { name: upstream.name, ahead, behind }
      continue
    }
    if (record.startsWith('# ')) continue
    if (record.startsWith('? ')) {
      const path = record.slice(2)
      assertPath(context.directory, path)
      const change: GitChange = { path, previousPath: null, status: '?', conflicted: false }
      changes.push(change)
      entries.set(entryKey('changes', path), {
        change,
        fingerprint: record,
        statusPaths: [path],
      })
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
    const statusPaths = previousPath ? [path, previousPath] : [path]
    if (type === 'u') {
      stagedFingerprint.push(record)
      const change: GitChange = { path, previousPath: null, status: 'U', conflicted: true }
      changes.push(change)
      entries.set(entryKey('changes', path), {
        change,
        fingerprint: record,
        statusPaths,
      })
      continue
    }
    if (code[0] !== '.') {
      const origin = code[0] === 'R' || code[0] === 'C' ? (previousPath ?? null) : null
      const fingerprint = `${type}\t${code[0]}\t${fields[4] ?? ''}\t${fields[7] ?? ''}\t${path}\t${origin ?? ''}`
      stagedFingerprint.push(fingerprint)
      const change: GitChange = {
        path,
        previousPath: origin,
        status: code[0]!,
        conflicted: false,
      }
      staged.push(change)
      entries.set(entryKey('staged', path), {
        change,
        fingerprint,
        statusPaths,
      })
    }
    if (code[1] !== '.') {
      const origin = code[1] === 'R' || code[1] === 'C' ? (previousPath ?? null) : null
      const change: GitChange = {
        path,
        previousPath: origin,
        status: code[1]!,
        conflicted: false,
      }
      changes.push(change)
      entries.set(entryKey('changes', path), {
        change,
        fingerprint: `${code[1]}\t${fields[4] ?? ''}\t${fields[5] ?? ''}\t${fields[7] ?? ''}\t${path}\t${origin ?? ''}`,
        statusPaths,
      })
    }
  }
  if (staged.length > GIT_DIFF_LIMITS.files || changes.length > GIT_DIFF_LIMITS.files)
    throw new Error(
      'Git Diffs supports up to 5,000 files per group. Narrow the changes using Git in Terminal.',
    )
  const stagedRevision = createHash('sha256')
    .update(`${branch ?? ''}\0${head ?? ''}\0${stagedFingerprint.join('\0')}`)
    .digest('hex')
  return {
    snapshot: {
      ...context,
      state: 'ready',
      branch,
      head,
      ...(upstream ? { upstream } : {}),
      revision: createHash('sha256').update(output).digest('hex'),
      stagedRevision,
      staged,
      changes,
    },
    entries,
  }
}

export function parseGitSnapshot(context: WorkbenchContext, output: string): GitReadySnapshot {
  return parseGitSnapshotInternal(context, output).snapshot
}

function standardError(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
    ? error.stderr
    : ''
}

function gitReadEnvironment(): NodeJS.ProcessEnv {
  return { ...gitEnvironment(), LC_ALL: 'C' }
}

export async function verifyGitRoot(context: WorkbenchContext): Promise<void> {
  const root = await runGit(context.directory, ['rev-parse', '--show-toplevel'], {
    env: gitReadEnvironment(),
    safeArgs: baseGitArguments(),
  })
  if (pathIdentity(await realpath(root.trim())) !== pathIdentity(context.directory))
    throw new Error('The Git working directory changed. Refresh the selected source workspace.')
}

async function readGitStatusOutput(
  context: WorkbenchContext,
  safeArgs: string[],
  paths?: readonly string[],
): Promise<string> {
  const args = [
    ...(paths?.length ? ['--literal-pathspecs'] : []),
    'status',
    '--porcelain=v2',
    '--branch',
    '--ahead-behind',
    '-z',
    '--untracked-files=all',
    ...(paths?.length ? ['--', ...paths] : []),
  ]
  return runGit(context.directory, args, {
    maxBuffer: 8 * 1024 * 1024,
    env: gitReadEnvironment(),
    safeArgs,
  })
}

export async function readGitSnapshot(
  context: WorkbenchContext,
  safeArgs?: string[],
): Promise<GitSnapshot> {
  try {
    await verifyGitRoot(context)
    const args = safeArgs ?? (await gitArguments(context.directory))
    const output = await readGitStatusOutput(context, args)
    const parsed = parseGitSnapshotInternal(context, output)
    rememberSnapshot(context.directory, parsed.snapshot.revision, {
      branch: parsed.snapshot.branch,
      head: parsed.snapshot.head,
      entries: parsed.entries,
    })
    return parsed.snapshot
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
      return await runGit(directory, args, {
        ...options,
        env: { ...(options?.env ?? gitEnvironment()), LC_ALL: 'C' },
      })
    } catch (error) {
      if (!isTransientIndexLock(error)) throw error
      if (attempt >= 3)
        throw new Error(
          'Git is using the index (index.lock). Wait for the other Git operation to finish, then try again.',
          { cause: error },
        )
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function readySnapshot(
  context: WorkbenchContext,
  safeArgs?: string[],
): Promise<GitReadySnapshot> {
  const snapshot = await readGitSnapshot(context, safeArgs)
  if (snapshot.state === 'missing-git')
    throw new Error('Install Git before changing this repository.')
  if (snapshot.state === 'not-repository')
    throw new Error('This directory is not a Git repository.')
  return snapshot
}

async function currentSnapshot(
  context: WorkbenchContext,
  revision: string,
  safeArgs?: string[],
): Promise<GitReadySnapshot> {
  const snapshot = await readySnapshot(context, safeArgs)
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
  safeArgs?: string[],
): Promise<GitReadySnapshot> {
  const snapshot = await readySnapshot(context, safeArgs)
  const matches = stagedRevision
    ? snapshot.stagedRevision === stagedRevision
    : snapshot.revision === revision
  if (!matches)
    throw new Error(
      'Git changes or the staged snapshot changed. Refresh and review them before trying again.',
    )
  return snapshot
}

async function verifySelectionEntry(
  context: WorkbenchContext,
  selection: GitSelection,
  expected: {
    branch: string | null
    head: string | null
    fingerprint: string
    statusPaths: string[]
  },
  safeArgs: string[],
): Promise<GitChange> {
  const output = await readGitStatusOutput(context, safeArgs, expected.statusPaths)
  const parsed = parseGitSnapshotInternal(context, output)
  if (parsed.snapshot.branch !== expected.branch || parsed.snapshot.head !== expected.head)
    throw new Error(
      'Git changes or the staged snapshot changed. Refresh and review them before trying again.',
    )
  const current = parsed.entries.get(entryKey(selection.group, selection.path))
  if (!current)
    throw new Error('This file is no longer in the selected Git group. Refresh the list.')
  if (current.fingerprint !== expected.fingerprint)
    throw new Error(
      'Git changes or the staged snapshot changed. Refresh and review them before trying again.',
    )
  return current.change
}

export async function readGitDiff(
  context: WorkbenchContext,
  selection: GitSelection,
  revision: string,
): Promise<GitDiff> {
  const cached = snapshotCache.get(cacheKey(context.directory, revision))
  let safeArgs: string[]
  let change: GitChange
  let expectedEntry:
    | { branch: string | null; head: string | null; fingerprint: string; statusPaths: string[] }
    | undefined

  if (cached) {
    const cachedEntry = cached.entries.get(entryKey(selection.group, selection.path))
    if (!cachedEntry)
      throw new Error('This file is no longer in the selected Git group. Refresh the list.')
    await verifyGitRoot(context)
    safeArgs = await gitArguments(context.directory)
    expectedEntry = {
      branch: cached.branch,
      head: cached.head,
      fingerprint: cachedEntry.fingerprint,
      statusPaths: cachedEntry.statusPaths,
    }
    change = await verifySelectionEntry(context, selection, expectedEntry, safeArgs)
  } else {
    safeArgs = await gitArguments(context.directory)
    const snapshot = await currentSnapshot(context, revision, safeArgs)
    const matched = snapshot[selection.group].find((item) => item.path === selection.path)
    if (!matched)
      throw new Error('This file is no longer in the selected Git group. Refresh the list.')
    change = matched
  }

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
    patch = await runGit(context.directory, args, {
      maxBuffer: GIT_DIFF_LIMITS.previewBytes,
      safeArgs,
    })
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
  if (expectedEntry) await verifySelectionEntry(context, selection, expectedEntry, safeArgs)
  else await currentSnapshot(context, revision, safeArgs)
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
  const expected = snapshotCache.get(cacheKey(context.directory, mutation.revision))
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
  const groupName = mutation.action === 'stage' ? 'changes' : 'staged'
  const group = snapshot[groupName]
  const live = snapshotCache.get(cacheKey(context.directory, snapshot.revision))
  const targets = new Set(mutation.paths)
  if (
    (!expected && snapshot.revision !== mutation.revision) ||
    (expected && (expected.head !== snapshot.head || expected.branch !== snapshot.branch)) ||
    (mutation.all &&
      (targets.size !== group.length || group.some((change) => !targets.has(change.path))))
  )
    throw new Error(
      'The selected Git changes changed. Refresh and review the list before trying again.',
    )
  const paths = new Set<string>()
  for (const path of mutation.paths) {
    const change = group.find((item) => item.path === path)
    const key = entryKey(groupName, path)
    if (
      !change ||
      (expected && expected.entries.get(key)?.fingerprint !== live?.entries.get(key)?.fingerprint)
    )
      throw new Error('The selected files changed. Refresh before staging or unstaging.')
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
