import { createHash } from 'node:crypto'
import { devNull } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_GIT_REMOTES,
  type GitRemoteBranch,
  type GitRemoteFailure,
  type GitRemotePlan,
  type GitRemoteRequest,
  type GitRemoteResult,
  type GitRemoteTarget,
  type GitUpstreamRequest,
  type GitUpstreamResult,
} from '../../shared/git-remote'
import type { WorkbenchContext } from '../../shared/workbench'
import { verifyGitRoot } from './git-diffs'
import { baseGitArguments, gitArguments, gitEnvironment } from './git-safety'
import { withGitTransport } from './git-transport'
import { hasErrorCode, runGit } from './project-files'
import { inspectWorkspace, pathIdentity } from './source-workspaces'

const headRef = 'refs/heads/'
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const changed =
  'The branch or remote destination changed. Refresh Git Diffs and review the target again.'
const unsupported =
  'Use Terminal for this remote. Git Diffs supports one HTTPS, SSH or local bare repository push URL.'
const upstreamUnsupported =
  'Use Terminal for this upstream. Git Diffs needs a named remote with one HTTPS, SSH or local bare repository fetch URL.'
const localHookPath = process.platform === 'win32' ? 'NUL' : devNull

interface Destination {
  url: string
  label: string
  local: boolean
}

interface RemoteTarget {
  view: GitRemoteTarget
  endpoint: Destination | null
  ref: string
  trackingRef: string | null
}

type TargetPlan =
  | { status: 'resolved'; target: RemoteTarget }
  | { status: 'choose'; targets: RemoteTarget[] }
  | Extract<GitRemotePlan, { status: 'unavailable' }>

interface UpstreamTarget {
  endpoint: Destination
  ref: string
  tracking: string
}

function localGit(directory: string, args: string[], useUserConfig = false): Promise<string> {
  return runGit(directory, args, {
    safeArgs: baseGitArguments(),
    env: { ...gitEnvironment({ useUserConfig }), LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1' },
    maxBuffer: 256 * 1024,
  })
}

async function pushSettings(directory: string, branch: string) {
  let output: string
  try {
    output = await localGit(
      directory,
      [
        'config',
        '--null',
        '--get-regexp',
        '^(branch\\..*\\.(pushremote|remote)|remote\\.pushdefault|push\\.default)$',
      ],
      true,
    )
  } catch (error) {
    if (!hasErrorCode(error, 1)) throw error
    output = ''
  }
  const values = new Map<string, string>()
  for (const entry of output.split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\n')
    values.set(separator < 0 ? entry : entry.slice(0, separator), entry.slice(separator + 1))
  }
  const branchRemote = values.get(`branch.${branch}.remote`)
  return {
    remote:
      values.get(`branch.${branch}.pushremote`) ?? values.get('remote.pushdefault') ?? branchRemote,
    branchRemote,
    mode: values.get('push.default')?.toLowerCase(),
  }
}

export async function hasSeparateGitPush(directory: string, branch: string): Promise<boolean> {
  const { remote, branchRemote, mode } = await pushSettings(directory, branch)
  if (remote !== branchRemote) return true
  if (mode !== 'current') return false
  const ref = `${headRef}${branch}`
  const upstreamRef = await localGit(
    directory,
    ['for-each-ref', '--format=%(upstream:remoteref)', '--', ref],
    true,
  )
  return upstreamRef.trimEnd() !== ref
}

async function config(
  directory: string,
  key: string,
  flags: string[] = [],
): Promise<string | null> {
  try {
    return (
      await localGit(directory, ['config', '--null', ...flags, '--get', '--', key], true)
    ).replace(/\0$/, '')
  } catch (error) {
    if (hasErrorCode(error, 1)) return null
    throw error
  }
}

function destination(directory: string, url: string): Destination | null {
  if (!url || url.length > 4096 || /[\u0000-\u001f\u007f]/.test(url) || /^[\w+.-]+::/.test(url))
    return null
  if (isAbsolute(url)) return { url, label: url, local: true }
  if (!url.includes('://')) {
    const scp = /^(?:[A-Za-z0-9_.-]+@)?([A-Za-z0-9][A-Za-z0-9.-]*):([^?#]+)$/.exec(url)
    if (scp) return { url, label: `${scp[1]}/${scp[2]}`, local: false }
    if (url.includes(':')) return null
    const path = resolve(directory, url)
    return { url: path, label: path, local: true }
  }
  try {
    const parsed = new URL(url)
    if (parsed.search || parsed.hash || parsed.password) return null
    if (parsed.protocol === 'file:' && !parsed.username) {
      const path = fileURLToPath(parsed)
      return { url: path, label: path, local: true }
    }
    if (
      parsed.hostname &&
      ((parsed.protocol === 'https:' && !parsed.username) || parsed.protocol === 'ssh:')
    )
      return { url, label: `${parsed.host}${parsed.pathname}`, local: false }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
  }
  return null
}

function refMatch(pattern: string, ref: string): string | null {
  const wildcard = pattern.indexOf('*')
  if (wildcard < 0) return pattern === ref ? '' : null
  const prefix = pattern.slice(0, wildcard)
  const suffix = pattern.slice(wildcard + 1)
  return ref.startsWith(prefix) &&
    ref.endsWith(suffix) &&
    ref.length >= prefix.length + suffix.length
    ? ref.slice(prefix.length, ref.length - suffix.length)
    : null
}

async function trackingRef(directory: string, remote: string, ref: string): Promise<string | null> {
  let fetch: string
  try {
    fetch = await localGit(
      directory,
      ['config', '--null', '--get-all', '--', `remote.${remote}.fetch`],
      true,
    )
  } catch (error) {
    if (hasErrorCode(error, 1)) return null
    throw error
  }
  const destinations = new Set<string>()
  for (const spec of fetch.split('\0')) {
    if (spec.startsWith('^') && refMatch(spec.slice(1), ref) !== null) return null
    const [source, target] = spec.replace(/^\+/, '').split(':')
    if (!source || !target?.startsWith(`refs/remotes/${remote}/`)) continue
    const match = refMatch(source, ref)
    if (match !== null) destinations.add(target.replace('*', () => match))
  }
  return destinations.size === 1 ? ([...destinations][0] ?? null) : null
}

async function readTarget(
  directory: string,
  remote: string,
  ref: string,
  selection: 'resolved' | 'choose',
): Promise<RemoteTarget> {
  const [urls, tracking, refspec, mirror] = await Promise.all([
    localGit(directory, ['remote', 'get-url', '--push', '--all', '--', remote], true),
    trackingRef(directory, remote, ref),
    config(directory, `remote.${remote}.push`),
    config(directory, `remote.${remote}.mirror`, ['--bool']),
  ])
  const entries = urls.replace(/\r?\n$/, '').split(/\r?\n/)
  const endpoint = entries.length === 1 ? destination(directory, entries[0]!) : null
  const unavailable =
    refspec !== null || mirror === 'true'
      ? 'This remote uses a custom push mapping or mirroring. Push in Terminal.'
      : !endpoint
        ? unsupported
        : !tracking
          ? 'This remote does not track the target branch. Configure its fetch mapping in Terminal.'
          : null
  return {
    endpoint,
    ref,
    trackingRef: tracking,
    view: {
      id: createHash('sha256')
        .update(JSON.stringify([selection, remote, ref, endpoint?.url, tracking]))
        .digest('hex'),
      remote,
      branch: ref.slice(headRef.length),
      destination: endpoint?.label ?? '',
      unavailable,
    },
  }
}

async function checkedOutBranch(
  context: WorkbenchContext,
  request: Pick<GitRemoteBranch, 'branch' | 'head'>,
) {
  await verifyGitRoot(context)
  const directory = context.directory
  const branchRef = `${headRef}${request.branch}`
  const [ref, head, checkedOut, upstreamRemote, upstreamRef, tracking, upstreamName] = (
    await localGit(
      directory,
      [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(upstream:short)',
        '--',
        branchRef,
      ],
      true,
    )
  )
    .trimEnd()
    .split('\0')
  if (ref !== branchRef || head !== request.head || checkedOut !== '*') throw new Error(changed)
  return { branchRef, upstreamRemote, upstreamRef, tracking, upstreamName }
}

async function targetPlan(
  context: WorkbenchContext,
  request: GitRemoteBranch,
): Promise<TargetPlan> {
  const { branchRef, upstreamRemote, upstreamRef } = await checkedOutBranch(context, request)
  const directory = context.directory
  if (request.action === 'publish' && (upstreamRemote || upstreamRef)) throw new Error(changed)
  if (request.action === 'push' && (!upstreamRemote || !upstreamRef?.startsWith(headRef)))
    throw new Error(
      'This branch has no pushable upstream. Check its tracking configuration in Terminal.',
    )

  const [remotesText, settings] = await Promise.all([
    localGit(directory, ['remote'], true),
    pushSettings(directory, request.branch),
  ])
  const remotes = remotesText.trimEnd().split(/\r?\n/).filter(Boolean)
  // Git can choose the remote even when the branch does not yet have an upstream.
  const remote =
    settings.remote ??
    (remotes.length === 1 ? remotes[0] : undefined) ??
    (remotes.includes('origin') ? 'origin' : undefined)
  if (remote !== undefined && !remotes.includes(remote))
    return {
      status: 'unavailable',
      message: 'The configured Git push destination is not a named remote. Check it in Terminal.',
    }
  const { mode } = settings
  if (
    (mode && !['simple', 'upstream', 'tracking', 'current'].includes(mode)) ||
    (request.action === 'push' &&
      (mode === 'upstream' || mode === 'tracking') &&
      remote !== upstreamRemote)
  )
    return {
      status: 'unavailable',
      message: 'This Git push configuration requires Terminal.',
    }
  if (remote !== undefined) {
    const ref =
      request.action === 'push' && remote === upstreamRemote && mode !== 'current'
        ? (upstreamRef ?? branchRef)
        : branchRef
    return { status: 'resolved', target: await readTarget(directory, remote, ref, 'resolved') }
  }
  if (remotes.length > MAX_GIT_REMOTES)
    throw new Error('This repository has too many remotes to list. Publish the branch in Terminal.')
  return {
    status: 'choose',
    targets: await Promise.all(
      remotes.map((name) => readTarget(directory, name, branchRef, 'choose')),
    ),
  }
}

async function selectedTarget(
  context: WorkbenchContext,
  request: GitRemoteRequest,
): Promise<RemoteTarget | undefined> {
  const plan = await targetPlan(context, request)
  if (plan.status === 'resolved')
    return plan.target.view.id === request.targetId ? plan.target : undefined
  if (plan.status === 'choose') return plan.targets.find(({ view }) => view.id === request.targetId)
}

export async function readGitRemoteTargets(
  context: WorkbenchContext,
  branch: GitRemoteBranch,
): Promise<GitRemotePlan> {
  try {
    const plan = await targetPlan(context, branch)
    if (plan.status === 'resolved') return { status: 'resolved', target: plan.target.view }
    if (plan.status === 'choose')
      return { status: 'choose', targets: plan.targets.map(({ view }) => view) }
    return plan
  } catch (error) {
    if (typeof error === 'object' && error && 'stderr' in error)
      throw new Error(
        'Git could not read the configured remotes. Check the Git configuration in Terminal.',
      )
    throw error
  }
}

function failure(message: string, recovery: GitRemoteFailure['recovery']): GitRemoteFailure {
  return { status: 'failed', message, recovery }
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

async function recordTracking(
  context: WorkbenchContext,
  request: GitRemoteRequest,
  target: RemoteTarget,
  previousTracking: string,
  validate: () => void,
): Promise<Extract<GitRemoteResult, { status: 'done' }>> {
  try {
    const current = await selectedTarget(context, request)
    if (
      !current?.trackingRef ||
      current.view.unavailable ||
      current.trackingRef !== target.trackingRef
    )
      throw new Error(changed)
    validate()
    await localGit(context.directory, [
      'update-ref',
      '--no-deref',
      '-m',
      'cohort: update pushed branch',
      current.trackingRef,
      request.head,
      previousTracking,
    ])
    if (request.action === 'publish')
      await localGit(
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
    const target = await selectedTarget(context, request)
    if (!target) return failure(changed, 'refresh')
    if (!target.endpoint || !target.trackingRef || target.view.unavailable)
      return failure(target.view.unavailable ?? unsupported, 'terminal')
    const endpoint = target.endpoint
    const [objects, shallow, tracking] = await Promise.all([
      localGit(directory, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
      localGit(directory, ['rev-parse', '--is-shallow-repository']),
      localGit(directory, ['for-each-ref', '--format=%(objectname)', '--', target.trackingRef]),
    ])
    if (shallow.trim() === 'true')
      return failure('Use Terminal to push from this shallow repository.', 'terminal')
    if (endpoint.local) {
      const bare = await localGit(directory, [
        `--git-dir=${endpoint.url}`,
        'rev-parse',
        '--is-bare-repository',
      ])
      if (bare.trim() !== 'true')
        return failure(
          'Use a bare repository as the local push destination, or push in Terminal.',
          'terminal',
        )
    }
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
        const current = await selectedTarget(context, request)
        if (!current || current.view.unavailable) return failure(changed, 'refresh')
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
    if (
      error instanceof Error &&
      (error.message === changed || /source workspace|working directory/.test(error.message))
    )
      return failure(changed, 'refresh')
    return failure(
      'Git could not prepare the remote operation. Check the repository and remote configuration in Terminal.',
      'terminal',
    )
  }
}

async function readUpstreamTarget(
  context: WorkbenchContext,
  request: GitUpstreamRequest,
): Promise<UpstreamTarget | GitRemoteFailure> {
  const { upstreamRemote, upstreamRef, tracking, upstreamName } = await checkedOutBranch(
    context,
    request,
  )
  if (upstreamName !== request.upstream) return failure(changed, 'refresh')
  if (!upstreamRemote || upstreamRemote === '.' || !upstreamRef?.startsWith(headRef) || !tracking)
    return failure(upstreamUnsupported, 'terminal')
  const [urls, mapped] = await Promise.all([
    localGit(context.directory, ['remote', 'get-url', '--all', '--', upstreamRemote], true),
    trackingRef(context.directory, upstreamRemote, upstreamRef),
  ])
  const entries = urls.replace(/\r?\n$/, '').split(/\r?\n/)
  const endpoint = entries.length === 1 ? destination(context.directory, entries[0]!) : null
  if (!endpoint || mapped !== tracking) return failure(upstreamUnsupported, 'terminal')
  return { endpoint, ref: upstreamRef, tracking }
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
    await localGit(directory, ['merge-base', '--is-ancestor', next, request.head])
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
    return failure(changed, 'refresh')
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
    await checkedOutBranch(context, { branch: request.branch, head: next })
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
    const target = await readUpstreamTarget(context, request)
    if ('status' in target) return target
    const [objects, shallow, trackingState] = await Promise.all([
      localGit(directory, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
      localGit(directory, ['rev-parse', '--is-shallow-repository']),
      localGit(directory, [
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
    if (
      target.endpoint.local &&
      (
        await localGit(directory, [
          `--git-dir=${target.endpoint.url}`,
          'rev-parse',
          '--is-bare-repository',
        ])
      ).trim() !== 'true'
    )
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
    const current = await readUpstreamTarget(context, request)
    if (
      'status' in current ||
      current.endpoint.url !== target.endpoint.url ||
      current.ref !== target.ref ||
      current.tracking !== target.tracking
    )
      return failure(changed, 'refresh')
    validate()
    try {
      await localGit(directory, [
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
    if (
      error instanceof Error &&
      (error.message === changed || /source workspace|working directory/.test(error.message))
    )
      return failure(changed, 'refresh')
    return failure(
      'Git could not prepare the upstream operation. Check the repository and remote configuration in Terminal.',
      'terminal',
    )
  }
}
