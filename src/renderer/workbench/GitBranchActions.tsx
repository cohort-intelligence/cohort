import { AlertCircle, Download, RefreshCw, Upload } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '../../shared/contracts/errors'
import type { GitReadySnapshot } from '../../shared/git-diffs'
import type {
  GitRemoteBranch,
  GitRemoteFailure,
  GitRemoteRequest,
  GitRemoteResult,
  GitRemoteTarget,
  GitUpstreamRequest,
} from '../../shared/git-remote'
import { sameWorkbenchScope, type WorkbenchScope } from '../../shared/workbench'
import { useAnchoredContextMenu } from '../components/ContextMenu'
import { useNativeDialog } from '../components/useNativeDialog'

type RemoteFailure = Exclude<GitRemoteResult, { status: 'done' }>
interface RemoteIntent {
  branch: GitRemoteBranch
  scope: WorkbenchScope
}

type SendStep = {
  step: 'send'
  intent: RemoteIntent
  target: GitRemoteTarget
  check?: GitRemoteRequest['check']
}
type RunStep = { step: 'resolve'; intent: RemoteIntent } | SendStep
type RemoteState =
  | RunStep
  | { step: 'choose'; intent: RemoteIntent; targets: GitRemoteTarget[] }
  | { step: 'issue'; intent: RemoteIntent; target?: GitRemoteTarget; result: RemoteFailure }

interface UpstreamWork {
  intent: RemoteIntent
  action: GitUpstreamRequest['action']
  upstream: string
}

type UpstreamState = UpstreamWork & { failure?: GitRemoteFailure }
type BranchAction = { kind: 'send' | 'pull' | 'refresh'; label: string }

const branchIcons = {
  send: Upload,
  pull: Download,
  refresh: RefreshCw,
}

function actionLabel(branch: GitRemoteBranch): string {
  return branch.action === 'publish' ? 'Publish Branch' : 'Push'
}

function targetLabel(target: GitRemoteTarget): string {
  return `${target.remote}/${target.branch}`
}

function sameIntent(current: RemoteIntent | null, reviewed: RemoteIntent): boolean {
  return Boolean(
    current &&
    sameWorkbenchScope(current.scope, reviewed.scope) &&
    current.branch.branch === reviewed.branch.branch &&
    current.branch.head === reviewed.branch.head &&
    current.branch.action === reviewed.branch.action,
  )
}

function GitRemoteDialog({
  branch,
  targets,
  close,
  terminal,
  select,
}: {
  branch: GitRemoteBranch
  targets: GitRemoteTarget[]
  close(): void
  terminal(): void
  select(target: GitRemoteTarget): void
}) {
  const id = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const dialog = useNativeDialog(title)
  const [targetId, setTargetId] = useState('')
  const label = actionLabel(branch)
  const target = targets.find(({ id }) => id === targetId)
  const issue =
    target?.unavailable ??
    (targets.length ? null : 'No Git remotes are configured. Add a remote in Terminal.')
  return (
    <dialog
      ref={dialog}
      className="plugin-dialog git-remote-dialog"
      aria-labelledby={`${id}-title`}
      closedby="closerequest"
      onClose={close}
    >
      <header className="plugin-dialog-header">
        <h2 id={`${id}-title`} ref={title} tabIndex={-1}>
          {label}
        </h2>
      </header>
      <div className="plugin-dialog-body git-remote-dialog-body">
        <dl className="git-remote-route">
          <div>
            <dt>Local branch</dt>
            <dd>{branch.branch}</dd>
          </div>
          <div>
            <dt>Destination</dt>
            <dd>{target ? targetLabel(target) : 'No destination selected'}</dd>
          </div>
        </dl>
        {targets.length > 0 && (
          <label className="field">
            Remote
            <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="">Choose a remote</option>
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.remote}
                </option>
              ))}
            </select>
          </label>
        )}
        {target?.destination && (
          <p className="git-remote-location" title={target.destination}>
            {target.destination}
          </p>
        )}
        <p className="muted">
          Only committed changes are sent. Staged and unstaged files stay local.
        </p>
        {issue && (
          <div className="git-action-issue error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <p>{issue}</p>
          </div>
        )}
      </div>
      <footer className="plugin-dialog-footer">
        <button type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        {issue ? (
          <button
            type="button"
            className="primary"
            onClick={() => {
              dialog.current?.close()
              terminal()
            }}
          >
            Open Terminal
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!target}
            onClick={() => target && select(target)}
          >
            {label}
          </button>
        )}
      </footer>
    </dialog>
  )
}

export function GitBranchActions({
  snapshot,
  visible,
  disabled,
  start,
  finish,
  refresh,
  reload,
  refreshControl,
  localRefreshNeeded,
  terminal,
  explain,
  complete,
  children,
}: {
  snapshot: GitReadySnapshot | null
  visible: boolean
  disabled: boolean
  start(): boolean
  finish(): void
  refresh(): void
  reload(): void
  refreshControl: ReactNode
  localRefreshNeeded: boolean
  terminal(): void
  explain(message: string, recovery?: 'terminal'): void
  complete(
    message: string | null,
    issue?: { message: string; recovery: 'terminal' | 'refresh' },
  ): void
  children: ReactNode
}) {
  const [state, setState] = useState<RemoteState | null>(null)
  const [upstreamState, setUpstreamState] = useState<UpstreamState | null>(null)
  const [waiting, setWaiting] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const fetchButton = useRef<HTMLButtonElement>(null)
  const recoveryButton = useRef<HTMLButtonElement>(null)
  const keyboardFetch = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const track = snapshot?.upstream
  const action = track ? 'push' : 'publish'
  const intent: RemoteIntent | null =
    snapshot?.branch && snapshot.head
      ? { branch: { branch: snapshot.branch, head: snapshot.head, action }, scope: snapshot.scope }
      : null
  const latest = useRef({ intent, upstream: track?.name, visible })
  latest.current = { intent, upstream: track?.name, visible }
  const active = state && sameIntent(intent, state.intent) ? state : null
  const issue = active?.step === 'issue' ? active : null
  const result = issue?.result
  const check = result?.status === 'unconfirmed' ? { previousHead: result.previousHead } : undefined
  const recovery = result?.status === 'failed' ? result.recovery : null
  const upstream =
    upstreamState &&
    sameIntent(intent, upstreamState.intent) &&
    track?.name === upstreamState.upstream
      ? upstreamState
      : null
  const upstreamIssue = upstream?.failure
  const needsRecovery =
    Boolean(check) || recovery === 'refresh' || upstreamIssue?.recovery === 'refresh'
  const blocked = disabled || needsRecovery
  const ahead = track?.ahead ?? 0
  const behind = track?.behind ?? 0
  const separatePush = snapshot?.separatePush === true
  const branchActions: BranchAction[] = [
    { kind: 'pull', label: behind ? `Pull ${behind}` : 'Pull' },
    {
      kind: 'send',
      label:
        !track && snapshot?.branch
          ? 'Publish Branch'
          : ahead && !separatePush
            ? `Push ${ahead}`
            : 'Push',
    },
  ]
  const menuActions: BranchAction[] = [
    ...branchActions,
    ...(track ? [{ kind: 'refresh' as const, label: 'Refresh Git Diffs' }] : []),
  ]
  const entry = snapshot ? { id: `${snapshot.scope.sourceId}:${action}` } : null
  const menu = useAnchoredContextMenu({
    items: entry ? [entry] : [],
    disabled: blocked,
    hidden: !visible || active?.step === 'choose',
  })

  useLayoutEffect(() => {
    if (disabled) return
    setWaiting(false)
    if (!keyboardFetch.current) return
    keyboardFetch.current = false
    if (visible && document.activeElement === document.body)
      fetchButton.current?.focus({ preventScroll: true })
  }, [disabled, visible])

  const run = async (work: RunStep): Promise<void> => {
    const { intent } = work
    const isCurrent = (): boolean => mounted.current && sameIntent(latest.current.intent, intent)
    if (!latest.current.visible || !isCurrent() || !start()) return
    setUpstreamState(null)
    setState(work)
    let sending: SendStep | undefined
    try {
      if (work.step === 'resolve') {
        const plan = await window.cohort.git.remoteTargets(intent.scope, intent.branch)
        if (!isCurrent() || !latest.current.visible) {
          setState(null)
          return
        }
        if (plan.status === 'choose') {
          setState({ step: 'choose', intent, targets: plan.targets })
          return
        }
        if (plan.status === 'unavailable') {
          setState({
            step: 'issue',
            intent,
            result: { status: 'failed', recovery: 'terminal', message: plan.message },
          })
          return
        }
        if (plan.target.unavailable) {
          setState({
            step: 'issue',
            intent,
            target: plan.target,
            result: { status: 'failed', recovery: 'terminal', message: plan.target.unavailable },
          })
          return
        }
        sending = { step: 'send', intent, target: plan.target }
        setState(sending)
      } else sending = work
      const { target, check } = sending
      const response = await window.cohort.git.sendBranch(intent.scope, {
        ...intent.branch,
        targetId: target.id,
        ...(check ? { check } : {}),
      })
      if (!isCurrent()) {
        if (mounted.current) setState(null)
        return
      }
      if (response.status === 'done') {
        setState(null)
        complete(
          response.upToDate
            ? `No outgoing commits to ${targetLabel(target)}.`
            : `${intent.branch.action === 'publish' ? 'Published' : 'Pushed'} to ${targetLabel(target)}.`,
          response.notice ? { message: response.notice, recovery: 'terminal' } : undefined,
        )
      } else setState({ step: 'issue', intent, target, result: response })
    } catch (error) {
      if (!isCurrent()) {
        if (mounted.current) setState(null)
        return
      }
      const message = errorMessage(error).replace(
        /^Error invoking remote method 'cohort:git-(?:remote-targets|send-branch)': Error: /,
        '',
      )
      const changed = /source workspace|working directory|destination changed/i.test(message)
      setState({
        step: 'issue',
        intent,
        ...(sending ? { target: sending.target } : {}),
        result:
          sending && !changed
            ? {
                status: 'unconfirmed',
                message:
                  'Git did not confirm the remote update. Check the remote before trying again.',
                previousHead: sending.check?.previousHead ?? null,
              }
            : { status: 'failed', message, recovery: changed ? 'refresh' : 'terminal' },
      })
    } finally {
      finish()
    }
  }
  const recover = (): void => {
    if (recovery === 'refresh') {
      setState(null)
      refresh()
    } else if (issue?.target)
      void run({
        step: 'send',
        intent: issue.intent,
        target: issue.target,
        ...(check ? { check } : {}),
      })
  }

  const runUpstream = async (work: UpstreamWork): Promise<void> => {
    const isCurrent = (): boolean =>
      mounted.current &&
      sameIntent(latest.current.intent, work.intent) &&
      latest.current.upstream === work.upstream
    if (!latest.current.visible || !isCurrent() || !start()) return
    setState(null)
    setUpstreamState(work)
    try {
      const { branch, head } = work.intent.branch
      const result = await window.cohort.git.updateUpstream(work.intent.scope, {
        action: work.action,
        branch,
        head,
        upstream: work.upstream,
      })
      if (!isCurrent()) return
      if (result.status === 'failed') {
        setUpstreamState({ ...work, failure: result })
        reload()
        return
      }
      setUpstreamState(null)
      const message =
        work.action === 'fetch'
          ? null
          : result.head === head
            ? `No incoming commits from ${work.upstream}.`
            : `Pulled from ${work.upstream}.`
      const refreshError = result.refreshError && `Refresh failed: ${result.refreshError}`
      complete(
        message,
        refreshError
          ? { message: message ? `${message} ${refreshError}` : refreshError, recovery: 'refresh' }
          : undefined,
      )
    } catch (error) {
      if (!isCurrent()) return
      const message = errorMessage(error).replace(
        /^Error invoking remote method 'cohort:git-update-upstream': Error: /,
        '',
      )
      const recovery = /wait for (active work|the current Git)/i.test(message)
        ? 'retry'
        : /source workspace|working directory/i.test(message)
          ? 'refresh'
          : 'terminal'
      setUpstreamState({ ...work, failure: { status: 'failed', message, recovery } })
      reload()
    } finally {
      if (!isCurrent() && mounted.current) setUpstreamState(null)
      finish()
    }
  }

  const updateUpstream = (action: GitUpstreamRequest['action']): void => {
    if (!blocked && intent && track) void runUpstream({ intent, action, upstream: track.name })
  }
  const refreshLocal = (): void => {
    setUpstreamState(null)
    if (recovery === 'refresh') setState(null)
    refresh()
  }
  const perform = (kind: BranchAction['kind']): void => {
    if (kind === 'refresh') {
      refreshLocal()
      return
    }
    if (needsRecovery && !disabled) {
      recoveryButton.current?.focus({ preventScroll: true })
      return
    }
    if (disabled) {
      setWaiting(true)
      return
    }
    if (!intent) {
      explain(
        !snapshot?.branch
          ? 'Switch to a branch before pulling or pushing.'
          : kind === 'pull'
            ? 'Create a commit before pulling.'
            : 'Create a commit before publishing.',
      )
      return
    }
    if (kind === 'send') void run({ step: 'resolve', intent })
    else if (track) updateUpstream('pull')
    else {
      if (issue) setState(null)
      explain(
        'This branch has no upstream to pull from. Publish it or set an upstream in Terminal.',
        'terminal',
      )
    }
  }

  const sending = active?.step === 'resolve' || active?.step === 'send'
  const fetching = upstream?.action === 'fetch' && !upstreamIssue
  const pulling = upstream?.action === 'pull' && !upstreamIssue
  return (
    <>
      <div className="git-context-bar">
        <div
          className="git-context-source"
          data-menu-open={menu.openMenu ? true : undefined}
          tabIndex={-1}
          onContextMenu={(event) => {
            if (entry) menu.openFromContextMenu(event, entry)
          }}
          onKeyDown={(event) => {
            const anchor =
              event.target instanceof HTMLButtonElement
                ? event.target
                : (trigger.current ?? fetchButton.current)
            if (
              !entry ||
              !anchor ||
              (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
            )
              return
            event.preventDefault()
            menu.openFromButton(anchor, entry, true)
          }}
        >
          {children}
        </div>
        <div className="git-remote-actions">
          {intent && track && !localRefreshNeeded ? (
            <button
              type="button"
              className={`icon-button${fetching ? ' refreshing' : ''}`}
              ref={fetchButton}
              aria-label="Fetch remote status"
              title={`Fetch ${track.name}`}
              aria-busy={fetching || undefined}
              disabled={blocked}
              onClick={(event) => {
                if (event.detail === 0) keyboardFetch.current = true
                updateUpstream('fetch')
              }}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          ) : (
            refreshControl
          )}
          {snapshot &&
            branchActions.map(({ kind, label }) => {
              const Icon = branchIcons[kind]
              const isPull = kind === 'pull'
              const title = isPull
                ? track && `Pull from ${track.name} (fast-forward only)`
                : track &&
                  (separatePush ? 'Push to the configured destination' : `Push to ${track.name}`)
              return (
                <button
                  type="button"
                  className="git-remote-trigger"
                  key={kind}
                  ref={isPull ? undefined : trigger}
                  title={title}
                  aria-busy={(isPull ? pulling : sending) || undefined}
                  onClick={() => perform(kind)}
                >
                  <Icon size={14} aria-hidden="true" />
                  {label}
                </button>
              )
            })}
        </div>
        {menu.renderMenu(
          () => 'Branch actions',
          () =>
            menuActions.map(({ kind, label }) => {
              const Icon = branchIcons[kind]
              return (
                <button
                  key={kind}
                  type="button"
                  role="menuitem"
                  onClick={(event) => {
                    menu.closeMenu(true, Boolean(event.detail))
                    perform(kind)
                  }}
                >
                  <Icon size={14} aria-hidden="true" /> {label}
                </button>
              )
            }),
        )}
      </div>
      {waiting && disabled && !sending && !pulling && !fetching && (
        <p className="git-progress muted" role="status">
          {localRefreshNeeded
            ? 'Refresh Git Diffs before trying again.'
            : 'Wait for Git Diffs to finish updating.'}
        </p>
      )}
      {upstream && !upstreamIssue && (
        <p className="git-progress muted" role="status">
          {upstream.action === 'fetch' ? 'Fetching' : 'Pulling from'} {upstream.upstream}…
        </p>
      )}
      {upstream && upstreamIssue && (
        <div className="git-action-issue git-error error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <p>{upstreamIssue.message}</p>
          {upstreamIssue.recovery === 'terminal' ? (
            <button type="button" onClick={terminal}>
              Open Terminal
            </button>
          ) : (
            <button
              type="button"
              disabled={disabled}
              ref={upstreamIssue.recovery === 'refresh' ? recoveryButton : undefined}
              onClick={
                upstreamIssue.recovery === 'retry'
                  ? () => updateUpstream(upstream.action)
                  : refreshLocal
              }
            >
              {upstreamIssue.recovery === 'retry' ? 'Retry' : 'Refresh'}
            </button>
          )}
        </div>
      )}
      {sending && (
        <p className="git-progress muted" role="status">
          {active.step === 'resolve'
            ? 'Reading Git push destination…'
            : `${active.check ? 'Checking' : action === 'publish' ? 'Publishing to' : 'Pushing to'} ${targetLabel(active.target)}…`}
        </p>
      )}
      {issue && (
        <div className="git-action-issue git-error error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <p>
            {issue.target ? `${targetLabel(issue.target)}: ` : ''}
            {issue.result.message}
          </p>
          {(check || recovery === 'terminal') && (
            <button type="button" onClick={terminal}>
              Open Terminal
            </button>
          )}
          {(check || recovery === 'refresh' || recovery === 'retry') && (
            <button
              type="button"
              disabled={disabled}
              ref={check || recovery === 'refresh' ? recoveryButton : undefined}
              onClick={recover}
            >
              {check ? 'Check remote' : recovery === 'refresh' ? 'Refresh' : 'Retry'}
            </button>
          )}
        </div>
      )}
      {visible && active?.step === 'choose' && (
        <GitRemoteDialog
          branch={active.intent.branch}
          targets={active.targets}
          close={() => {
            setState((previous) => (previous?.step === 'choose' ? null : previous))
            trigger.current?.focus({ preventScroll: true })
          }}
          terminal={terminal}
          select={(target) => void run({ step: 'send', intent: active.intent, target })}
        />
      )}
    </>
  )
}
