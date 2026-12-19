import { AlertCircle, Upload } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '../../shared/contracts/errors'
import type { GitReadySnapshot } from '../../shared/git-diffs'
import type {
  GitRemoteBranch,
  GitRemoteRequest,
  GitRemoteResult,
  GitRemoteTarget,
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
  refreshControl,
  terminal,
  complete,
  children,
}: {
  snapshot: GitReadySnapshot | null
  visible: boolean
  disabled: boolean
  start(): boolean
  finish(): void
  refresh(): void
  refreshControl: ReactNode
  terminal(): void
  complete(message: string, notice?: string): void
  children: ReactNode
}) {
  const [state, setState] = useState<RemoteState | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const action = snapshot?.upstream ? 'push' : 'publish'
  const intent: RemoteIntent | null =
    snapshot?.branch && snapshot.head
      ? { branch: { branch: snapshot.branch, head: snapshot.head, action }, scope: snapshot.scope }
      : null
  const latest = useRef({ intent, visible })
  latest.current = { intent, visible }
  const active = state && sameIntent(intent, state.intent) ? state : null
  const issue = active?.step === 'issue' ? active : null
  const result = issue?.result
  const check = result?.status === 'unconfirmed' ? { previousHead: result.previousHead } : undefined
  const recovery = result?.status === 'failed' ? result.recovery : null
  const blocked = disabled || Boolean(check) || recovery === 'refresh'
  const track = snapshot?.upstream
  const reason =
    snapshot &&
    (!snapshot.branch ? 'Detached HEAD' : !snapshot.head ? 'Commit before publishing' : null)
  const label = intent ? actionLabel(intent.branch) : null
  const entry = intent && label ? { id: `${intent.scope.sourceId}:${action}`, label } : null
  const menu = useAnchoredContextMenu({
    items: entry ? [entry] : [],
    disabled: blocked,
    hidden: !visible || active?.step === 'choose',
  })

  const run = async (work: RunStep): Promise<void> => {
    const { intent } = work
    const isCurrent = (): boolean => mounted.current && sameIntent(latest.current.intent, intent)
    if (!latest.current.visible || !isCurrent() || !start()) return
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
          `${intent.branch.action === 'publish' ? 'Published' : 'Pushed'} to ${targetLabel(target)}.`,
          response.notice,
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
  const publishOrPush = (): void => {
    if (!blocked && intent) void run({ step: 'resolve', intent })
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

  const caption = track
    ? `${track.name}${track.ahead ? ` · ↑${track.ahead}` : ''}${track.behind ? ` · ↓${track.behind}` : ''}`
    : reason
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
            if (
              !entry ||
              !trigger.current ||
              (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
            )
              return
            event.preventDefault()
            menu.openFromButton(trigger.current, entry, true)
          }}
        >
          {children}
        </div>
        {caption && (
          <small className="git-upstream" title={caption}>
            {caption}
          </small>
        )}
        {label && (
          <button
            type="button"
            className="git-remote-trigger"
            ref={trigger}
            disabled={blocked}
            onClick={publishOrPush}
          >
            <Upload size={14} aria-hidden="true" />
            {label}
          </button>
        )}
        {refreshControl}
        {menu.renderMenu(
          () => 'Branch actions',
          ({ label }) => (
            <button
              type="button"
              role="menuitem"
              onClick={(event) => {
                menu.closeMenu(true, Boolean(event.detail))
                publishOrPush()
              }}
            >
              <Upload size={14} /> {label}
            </button>
          ),
        )}
      </div>
      {(active?.step === 'resolve' || active?.step === 'send') && (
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
            <button type="button" disabled={disabled} onClick={recover}>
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
