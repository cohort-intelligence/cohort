import { devNull } from 'node:os'
import type {
  GitRemoteFailure,
  GitRemoteRequest,
  GitRemoteResult,
  GitUpstreamRequest,
  GitUpstreamResult,
} from '../../shared/git-remote'
import type { WorkbenchContext } from '../../shared/workbench'
import {
  GIT_PUSH_TARGET_UNSUPPORTED,
  GIT_REMOTE_TARGET_CHANGED,
  readCheckedOutBranch,
  readGitUpstreamTarget,
  runLocalGit,
  selectGitRemoteTarget,
  type RemoteTarget,
} from './git-remote-repository'
import { gitArguments, gitEnvironment } from './git-safety'
import { withGitTransport } from './git-transport'
import { hasErrorCode, runGit } from './project-files'
import { inspectWorkspace, pathIdentity } from './source-workspaces'

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const localHookPath = process.platform === 'win32' ? 'NUL' : devNull

function failure(message: string, recovery: GitRemoteFailure['recovery']): GitRemoteFailure {
  return { status: 'failed', message, recovery }
}

function targetChanged(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === GIT_REMOTE_TARGET_CHANGED ||
      /source workspace|working directory/.test(error.message))
  )
}

const authFailure =
  /authentication failed|permission denied|could not read username|access denied|returned error: (401|403)/i

function remoteFailure(text: string): GitRemoteResult | null {
  if (/non-fast-forward|fetch first|stale info/i.test(text))
    return failure(
      'The remote branch has changed. Sync it in Terminal before pushing again.',
      'terminal',
    )
  if (authFailure.test(text))
    return failure(
      'Git could not authenticate or does not have permission to push. Check access in Terminal.',
      'terminal',
    )
  if (/\[remote rejected\]|\[rejected\]/i.test(text))
    return failure(
      'The remote rejected the update. Check your access and branch rules in Terminal.',
      'terminal',
    )
  return null
}

function remoteHead(output: string, ref: string): string | null {
  if (!output.trim()) return null
  const entries = output.trimEnd().split('\n')
  const [head, actual] = entries[0]?.split('\t') ?? []
  if (entries.length !== 1 || actual !== ref || !head || !oid.test(head))
    throw new Error('Git returned an unexpected remote branch status.')
  return head
}

async function isBareRepository(directory: string, path: string): Promise<boolean> {
  const bare = await runLocalGit(directory, [
    `--git-dir=${path}`,
    'rev-parse',
    '--is-bare-repository',
  ])
  return bare.trim() === 'true'
}

async function recordTracking(
  context: WorkbenchContext,
  request: GitRemoteRequest,
  target: RemoteTarget,
  previousTracking: string,
  validate: () => void,
): Promise<Extract<GitRemoteResult, { status: 'done' }>> {
  try {
    const current = await selectGitRemoteTarget(context, request)
    if (
      !current?.trackingRef ||
      current.view.unavailable ||
      current.trackingRef !== target.trackingRef
    )
      throw new Error(GIT_REMOTE_TARGET_CHANGED)
    validate()
    await runLocalGit(context.directory, [
      'update-ref',
      '--no-deref',
      '-m',
      'cohort: update pushed branch',
      current.trackingRef,
      request.head,
      previousTracking,
    ])
    if (request.action === 'publish')
      await runLocalGit(
        context.directory,
        ['branch', `--set-upstream-to=${current.trackingRef}`, '--', request.branch],
        true,
      )
    return { status: 'done' }
  } catch {
    return {
      status: 'done',
      notice:
        'The remote has the commit, but local tracking could not refresh. Check the upstream in Terminal before pushing again.',
    }
  }
}

export async function sendGitBranch(
  context: WorkbenchContext,
  request: GitRemoteRequest,
  validate: () => void,
): Promise<GitRemoteResult> {
  let sent = false
  let previousHead = request.check?.previousHead ?? null
  const unknown = (): Extract<GitRemoteResult, { status: 'unconfirmed' }> => ({
    status: 'unconfirmed',
    previousHead,
    message: 'Git did not confirm the remote update. Check the remote before trying again.',
  })
  const directory = context.directory
  try {
    const target = await selectGitRemoteTarget(context, request)
    if (!target) return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
    if (!target.endpoint || !target.trackingRef || target.view.unavailable)
      return failure(target.view.unavailable ?? GIT_PUSH_TARGET_UNSUPPORTED, 'terminal')
    const endpoint = target.endpoint
    const [objects, shallow, tracking] = await Promise.all([
      runLocalGit(directory, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
      runLocalGit(directory, ['rev-parse', '--is-shallow-repository']),
      runLocalGit(directory, ['for-each-ref', '--format=%(objectname)', '--', target.trackingRef]),
    ])
    if (shallow.trim() === 'true')
      return failure('Use Terminal to push from this shallow repository.', 'terminal')
    if (endpoint.local && !(await isBareRepository(directory, endpoint.url)))
      return failure(
        'Use a bare repository as the local push destination, or push in Terminal.',
        'terminal',
      )
    return await withGitTransport(
      endpoint.url,
      objects.replace(/\r?\n$/, ''),
      request.head,
      async (run, alias) => {
        validate()
        const read = await run(['ls-remote', '--refs', '--', alias, target.ref])
        if (read.code !== 0 || read.interrupted)
          return request.check
            ? unknown()
            : (remoteFailure(read.stderr) ??
                failure(
                  'Git could not check the remote. Check the connection and try again.',
                  'retry',
                ))
        const before = remoteHead(read.stdout, target.ref)
        const previousTracking = oid.test(tracking.trim())
          ? tracking.trim()
          : '0'.repeat(request.head.length)
        if (request.check) {
          if (before === request.head)
            return recordTracking(context, request, target, previousTracking, validate)
          if (before === previousHead)
            return failure('The remote still shows the previous state. You can try again.', 'retry')
          return {
            ...unknown(),
            message:
              'The remote branch now points to a different commit. Verify the update in Terminal.',
          }
        }
        previousHead = before
        const current = await selectGitRemoteTarget(context, request)
        if (!current || current.view.unavailable)
          return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
        validate()
        sent = true
        const result = await run([
          'push',
          '--porcelain',
          '--no-verify',
          '--no-follow-tags',
          '--signed=no',
          '--recurse-submodules=no',
          ...(endpoint.local
            ? [`--receive-pack=git -c core.hooksPath=${localHookPath} receive-pack`]
            : []),
          '--',
          alias,
          `${request.head}:${target.ref}`,
        ])
        if (result.code !== 0 || result.interrupted)
          return (
            (result.interrupted ? null : remoteFailure(`${result.stdout}\n${result.stderr}`)) ??
            unknown()
          )
        const tracked = await recordTracking(context, request, target, previousTracking, validate)
        return request.action === 'push' &&
          result.stdout
            .split('\n')
            .some((line) => line.startsWith(`=\t${request.head}:${target.ref}\t`))
          ? { ...tracked, upToDate: true }
          : tracked
      },
    )
  } catch (error) {
    if (sent || request.check) return unknown()
    if (targetChanged(error)) return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
    return failure(
      'Git could not prepare the remote operation. Check the repository and remote configuration in Terminal.',
      'terminal',
    )
  }
}

function commandError(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
    ? error.stderr
    : ''
}

async function fastForward(
  context: WorkbenchContext,
  request: GitUpstreamRequest,
  next: string,
  validate: () => void,
): Promise<GitUpstreamResult> {
  const { directory } = context
  try {
    await runLocalGit(directory, ['merge-base', '--is-ancestor', next, request.head])
    return { status: 'done', head: request.head }
  } catch (error) {
    if (!hasErrorCode(error, 1)) throw error
  }
  const [current, safeArgs] = await Promise.all([
    inspectWorkspace(directory),
    gitArguments(directory),
  ])
  if (
    pathIdentity(current.path) !== pathIdentity(directory) ||
    current.branch !== request.branch ||
    current.head !== request.head
  )
    return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
  if (current.operation)
    return failure(
      `Finish or abort the current Git ${current.operation} in Terminal first.`,
      'terminal',
    )
  validate()
  try {
    await runGit(
      directory,
      [
        '-c',
        `branch.${request.branch}.mergeOptions=`,
        '-c',
        'submodule.recurse=false',
        '-c',
        'maintenance.auto=false',
        '-c',
        'gc.auto=0',
        'merge',
        '--ff-only',
        '--no-autostash',
        '--no-overwrite-ignore',
        '--no-stat',
        '--no-edit',
        '--no-verify-signatures',
        '--',
        next,
      ],
      {
        safeArgs,
        env: { ...gitEnvironment(), LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1' },
        maxBuffer: 256 * 1024,
      },
    )
  } catch (error) {
    const detail = commandError(error)
    if (/cannot fast-forward|not possible to fast-forward/i.test(detail))
      return failure(
        'The local and remote branches have diverged. Resolve them in Terminal.',
        'terminal',
      )
    if (/would be overwritten/i.test(detail))
      return failure(
        'Pull would overwrite local files. Commit, stash, or move those changes before pulling.',
        'terminal',
      )
    if (detail.includes('index.lock') && detail.includes('File exists'))
      return failure(
        'Git is using the index (index.lock). Wait for it to finish, then try again.',
        'retry',
      )
    return failure(
      'Git could not finish the fast-forward. Inspect the worktree in Terminal.',
      'terminal',
    )
  }
  try {
    await readCheckedOutBranch(context, { branch: request.branch, head: next })
  } catch {
    return failure(
      'Git finished the fast-forward, but the branch could not be verified. Refresh Git Diffs.',
      'refresh',
    )
  }
  return { status: 'done', head: next }
}

export async function updateGitUpstream(
  context: WorkbenchContext,
  request: GitUpstreamRequest,
  validate: () => void,
): Promise<GitUpstreamResult> {
  const { directory } = context
  try {
    const target = await readGitUpstreamTarget(context, request)
    if ('status' in target) return target
    const [objects, shallow, trackingState] = await Promise.all([
      runLocalGit(directory, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
      runLocalGit(directory, ['rev-parse', '--is-shallow-repository']),
      runLocalGit(directory, [
        'for-each-ref',
        '--count=1',
        '--format=%(refname)%00%(objectname)%00%(symref)',
        '--',
        target.tracking,
      ]),
    ])
    if (shallow.trim() === 'true')
      return failure('Use Terminal to fetch or pull in this shallow repository.', 'terminal')
    const [trackedRef, trackingHead, symref] = trackingState.trimEnd().split('\0')
    const previous = trackedRef === target.tracking ? trackingHead : '0'.repeat(request.head.length)
    if (!previous || !oid.test(previous) || symref)
      return failure(
        'Git could not use this remote-tracking ref. Check it in Terminal.',
        'terminal',
      )
    if (target.endpoint.local && !(await isBareRepository(directory, target.endpoint.url)))
      return failure('Use Terminal to fetch from this local non-bare repository.', 'terminal')
    const fetched = await withGitTransport(
      target.endpoint.url,
      objects.replace(/\r?\n$/, ''),
      request.head,
      async (run, alias) => {
        validate()
        const ref = 'refs/cohort/upstream'
        const result = await run([
          'fetch',
          '--no-tags',
          '--no-prune',
          '--no-recurse-submodules',
          '--no-write-fetch-head',
          '--no-auto-gc',
          '--',
          alias,
          `${target.ref}:${ref}`,
        ])
        if (result.code !== 0 || result.interrupted) {
          if (authFailure.test(result.stderr))
            return failure(
              'Git could not authenticate to the upstream. Check access in Terminal.',
              'terminal',
            )
          if (/couldn.t find remote ref/i.test(result.stderr))
            return failure(
              'The upstream branch no longer exists on the remote. Check tracking in Terminal.',
              'terminal',
            )
          return failure(
            'Git could not fetch the upstream. Check the connection and try again.',
            'retry',
          )
        }
        const resolved = await run(['rev-parse', '--verify', `${ref}^{commit}`])
        const head = resolved.stdout.trim()
        if (resolved.code !== 0 || resolved.interrupted || !oid.test(head))
          return failure(
            'Git did not return a valid upstream commit. Check the remote in Terminal.',
            'terminal',
          )
        return { status: 'done' as const, head }
      },
    )
    if (fetched.status === 'failed') return fetched
    const current = await readGitUpstreamTarget(context, request)
    if (
      'status' in current ||
      current.endpoint.url !== target.endpoint.url ||
      current.ref !== target.ref ||
      current.tracking !== target.tracking
    )
      return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
    validate()
    try {
      await runLocalGit(directory, [
        'update-ref',
        '--no-deref',
        '-m',
        'cohort: fetch upstream',
        target.tracking,
        fetched.head,
        previous,
      ])
    } catch (error) {
      if (/cannot lock ref/i.test(commandError(error)))
        return failure(
          'Git could not update local tracking. Refresh Git Diffs and try again.',
          'refresh',
        )
      return failure(
        'Git could not write the remote-tracking ref. Check the repository in Terminal.',
        'terminal',
      )
    }
    validate()
    return request.action === 'pull'
      ? await fastForward(context, request, fetched.head, validate)
      : { status: 'done', head: request.head }
  } catch (error) {
    if (targetChanged(error)) return failure(GIT_REMOTE_TARGET_CHANGED, 'refresh')
    return failure(
      'Git could not prepare the upstream operation. Check the repository and remote configuration in Terminal.',
      'terminal',
    )
  }
}
