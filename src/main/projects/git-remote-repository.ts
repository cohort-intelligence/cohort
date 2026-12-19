import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_GIT_REMOTES,
  type GitRemoteBranch,
  type GitRemoteFailure,
  type GitRemotePlan,
  type GitRemoteRequest,
  type GitRemoteTarget,
  type GitUpstreamRequest,
} from '../../shared/git-remote'
import type { WorkbenchContext } from '../../shared/workbench'
import { baseGitArguments, gitEnvironment } from './git-safety'
import { hasErrorCode, runGit } from './project-files'
import { verifyGitWorktreeRoot } from './source-workspaces'

export const GIT_REMOTE_TARGET_CHANGED =
  'The branch or remote destination changed. Refresh Git Diffs and review the target again.'
export const GIT_PUSH_TARGET_UNSUPPORTED =
  'Use Terminal for this remote. Git Diffs supports one HTTPS, SSH or local bare repository push URL.'
const upstreamUnsupported =
  'Use Terminal for this upstream. Git Diffs needs a named remote with one HTTPS, SSH or local bare repository fetch URL.'
const headRef = 'refs/heads/'

interface Destination {
  url: string
  label: string
  local: boolean
}

export interface RemoteTarget {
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

export function runLocalGit(
  directory: string,
  args: string[],
  useUserConfig = false,
): Promise<string> {
  return runGit(directory, args, {
    safeArgs: baseGitArguments(),
    env: { ...gitEnvironment({ useUserConfig }), LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1' },
    maxBuffer: 256 * 1024,
  })
}

async function pushSettings(directory: string, branch: string) {
  let output: string
  try {
    output = await runLocalGit(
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
  const upstreamRef = await runLocalGit(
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
      await runLocalGit(directory, ['config', '--null', ...flags, '--get', '--', key], true)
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

function singleDestination(directory: string, urls: string): Destination | null {
  const entries = urls.replace(/\r?\n$/, '').split(/\r?\n/)
  return entries.length === 1 ? destination(directory, entries[0]!) : null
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
    fetch = await runLocalGit(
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
    runLocalGit(directory, ['remote', 'get-url', '--push', '--all', '--', remote], true),
    trackingRef(directory, remote, ref),
    config(directory, `remote.${remote}.push`),
    config(directory, `remote.${remote}.mirror`, ['--bool']),
  ])
  const endpoint = singleDestination(directory, urls)
  const unavailable =
    refspec !== null || mirror === 'true'
      ? 'This remote uses a custom push mapping or mirroring. Push in Terminal.'
      : !endpoint
        ? GIT_PUSH_TARGET_UNSUPPORTED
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

export async function readCheckedOutBranch(
  context: WorkbenchContext,
  request: Pick<GitRemoteBranch, 'branch' | 'head'>,
) {
  await verifyGitWorktreeRoot(context.directory)
  const directory = context.directory
  const branchRef = `${headRef}${request.branch}`
  const [ref, head, checkedOut, upstreamRemote, upstreamRef, tracking, upstreamName] = (
    await runLocalGit(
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
  if (ref !== branchRef || head !== request.head || checkedOut !== '*')
    throw new Error(GIT_REMOTE_TARGET_CHANGED)
  return { branchRef, upstreamRemote, upstreamRef, tracking, upstreamName }
}

async function targetPlan(
  context: WorkbenchContext,
  request: GitRemoteBranch,
): Promise<TargetPlan> {
  const { branchRef, upstreamRemote, upstreamRef } = await readCheckedOutBranch(context, request)
  const directory = context.directory
  if (request.action === 'publish' && (upstreamRemote || upstreamRef))
    throw new Error(GIT_REMOTE_TARGET_CHANGED)
  if (request.action === 'push' && (!upstreamRemote || !upstreamRef?.startsWith(headRef)))
    throw new Error(
      'This branch has no pushable upstream. Check its tracking configuration in Terminal.',
    )

  const [remotesText, settings] = await Promise.all([
    runLocalGit(directory, ['remote'], true),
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

export async function selectGitRemoteTarget(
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

export async function readGitUpstreamTarget(
  context: WorkbenchContext,
  request: GitUpstreamRequest,
): Promise<UpstreamTarget | GitRemoteFailure> {
  const { upstreamRemote, upstreamRef, tracking, upstreamName } = await readCheckedOutBranch(
    context,
    request,
  )
  if (upstreamName !== request.upstream)
    return { status: 'failed', message: GIT_REMOTE_TARGET_CHANGED, recovery: 'refresh' }
  if (!upstreamRemote || upstreamRemote === '.' || !upstreamRef?.startsWith(headRef) || !tracking)
    return { status: 'failed', message: upstreamUnsupported, recovery: 'terminal' }
  const [urls, mapped] = await Promise.all([
    runLocalGit(context.directory, ['remote', 'get-url', '--all', '--', upstreamRemote], true),
    trackingRef(context.directory, upstreamRemote, upstreamRef),
  ])
  const endpoint = singleDestination(context.directory, urls)
  if (!endpoint || mapped !== tracking)
    return { status: 'failed', message: upstreamUnsupported, recovery: 'terminal' }
  return { endpoint, ref: upstreamRef, tracking }
}
