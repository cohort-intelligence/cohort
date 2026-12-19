import { createHash } from 'node:crypto'
import { devNull } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_GIT_REMOTES,
  type GitRemoteBranch,
  type GitRemotePlan,
  type GitRemoteRequest,
  type GitRemoteResult,
  type GitRemoteTarget,
} from '../../shared/git-remote'
import type { WorkbenchContext } from '../../shared/workbench'
import { verifyGitRoot } from './git-diffs'
import { baseGitArguments, gitEnvironment } from './git-safety'
import { withGitTransport } from './git-transport'
import { hasErrorCode, runGit } from './project-files'

const headRef = 'refs/heads/'
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const changed =
  'The branch or remote destination changed. Refresh Git Diffs and review the target again.'
const unsupported =
  'Use Terminal for this remote. Git Diffs supports one HTTPS, SSH or local bare repository push URL.'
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

function localGit(directory: string, args: string[], useUserConfig = false): Promise<string> {
  return runGit(directory, args, {
    safeArgs: baseGitArguments(),
    env: { ...gitEnvironment({ useUserConfig }), LC_ALL: 'C' },
    maxBuffer: 256 * 1024,
  })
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

async function targetPlan(
  context: WorkbenchContext,
  request: GitRemoteBranch,
): Promise<TargetPlan> {
  await verifyGitRoot(context)
  const directory = context.directory
  const branchRef = `${headRef}${request.branch}`
  const [ref, head, checkedOut, upstreamRemote, upstreamRef] = (
    await localGit(
      directory,
      [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:remotename)%00%(upstream:remoteref)',
        '--',
        branchRef,
      ],
      true,
    )
  )
    .trimEnd()
    .split('\0')
  if (ref !== branchRef || head !== request.head || checkedOut !== '*') throw new Error(changed)
  if (request.action === 'publish' && (upstreamRemote || upstreamRef)) throw new Error(changed)
  if (request.action === 'push' && (!upstreamRemote || !upstreamRef?.startsWith(headRef)))
    throw new Error(
      'This branch has no pushable upstream. Check its tracking configuration in Terminal.',
    )

  const [remotesText, pushRemote, pushDefault, branchRemote, pushMode] = await Promise.all([
    localGit(directory, ['remote'], true),
    config(directory, `branch.${request.branch}.pushRemote`),
    config(directory, 'remote.pushDefault'),
    config(directory, `branch.${request.branch}.remote`),
    config(directory, 'push.default'),
  ])
  const remotes = remotesText.trimEnd().split(/\r?\n/).filter(Boolean)
  // Git can choose the remote even when the branch does not yet have an upstream.
  const remote =
    pushRemote ??
    pushDefault ??
    branchRemote ??
    (remotes.length === 1 ? remotes[0] : undefined) ??
    (remotes.includes('origin') ? 'origin' : undefined)
  if (remote !== undefined && !remotes.includes(remote))
    return {
      status: 'unavailable',
      message: 'The configured Git push destination is not a named remote. Check it in Terminal.',
    }
  const mode = pushMode?.toLowerCase()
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

function failure(message: string, recovery: 'retry' | 'refresh' | 'terminal'): GitRemoteResult {
  return { status: 'failed', message, recovery }
}

function remoteFailure(text: string): GitRemoteResult | null {
  if (/non-fast-forward|fetch first|stale info/i.test(text))
    return failure(
      'The remote branch has changed. Sync it in Terminal before pushing again.',
      'terminal',
    )
  if (
    /authentication failed|permission denied|could not read username|access denied|returned error: (401|403)/i.test(
      text,
    )
  )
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
): Promise<GitRemoteResult> {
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
        'The remote was updated, but local tracking could not refresh. Check the upstream in Terminal before pushing again.',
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
        return recordTracking(context, request, target, previousTracking, validate)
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
