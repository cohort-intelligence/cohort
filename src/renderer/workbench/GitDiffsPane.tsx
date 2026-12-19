import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  RefreshCw,
  SquareTerminal,
} from 'lucide-react'
import { errorMessage } from '../../shared/contracts/errors'
import type { Project } from '../../shared/contracts/project'
import {
  GIT_DIFF_LIMITS,
  type GitDiff,
  type GitMutation,
  type GitSnapshot,
} from '../../shared/git-diffs'
import {
  sameWorkbenchScope,
  type WorkbenchContext,
  type WorkbenchGitTab,
  type WorkbenchScope,
} from '../../shared/workbench'
import { GitBranchActions } from './GitBranchActions'
import { GitChangeList, groupLabels, statusLabels } from './GitChangeList'
import { GitDiffPreview } from './GitDiffPreview'
import './git-diffs.css'

function isStaleScopeError(message: string): boolean {
  return /source workspace changed|working directory changed/i.test(message)
}

interface GitActionIssue {
  message: string
  recovery?: 'refresh' | 'terminal' | 'retry'
  retry?: { mutation: GitMutation; scope: WorkbenchScope }
}

function refreshIssue(error: unknown, applied?: string | null): GitActionIssue {
  const detail = errorMessage(error).replace(
    /^Error invoking remote method 'cohort:command': Error: /,
    '',
  )
  const message = `Refresh failed: ${detail}`
  return { message: applied ? `${applied} ${message}` : message, recovery: 'refresh' }
}

export function GitDiffsPane({
  project,
  context,
  view,
  visible,
  workspacePicker,
  change,
  refresh,
  retryContext,
  terminal,
  report,
}: {
  project?: Project
  context: WorkbenchContext
  view: WorkbenchGitTab
  visible: boolean
  workspacePicker?(branch: string | null | undefined): ReactNode
  change(update: (previous: WorkbenchGitTab) => WorkbenchGitTab): void
  refresh(): Promise<void>
  retryContext?(): void
  terminal(): void
  report(message: string): void
}) {
  const id = useId()
  const [snapshot, setSnapshot] = useState<GitSnapshot | null>(null)
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<GitActionIssue | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const readEpoch = useRef(0)
  const projectRef = useRef(project)
  projectRef.current = project
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const retryContextRef = useRef(retryContext)
  retryContextRef.current = retryContext
  const lastRevisionRef = useRef<string | null>(null)
  const syncedRevisionRef = useRef<string | null>(null)
  const syncingRef = useRef(false)
  const scopeRecoveryRef = useRef<string | null>(null)
  const directoryKeyRef = useRef(context.scope.directoryKey)
  if (directoryKeyRef.current !== context.scope.directoryKey) {
    directoryKeyRef.current = context.scope.directoryKey
    lastRevisionRef.current = null
    syncedRevisionRef.current = null
    scopeRecoveryRef.current = null
  }
  const [generation, reload] = useState(0)
  const message = useRef<HTMLTextAreaElement>(null)
  const controlColumn = useRef<HTMLDivElement>(null)
  const current =
    snapshot &&
    snapshot.scope.projectId === context.scope.projectId &&
    snapshot.scope.directoryKey === context.scope.directoryKey
      ? snapshot
      : null
  const scopeCurrent = current !== null && sameWorkbenchScope(current.scope, context.scope)
  const ready = current?.state === 'ready' ? current : null
  const selected = ready?.[view.group].find((file) => file.path === view.path)
  const preview =
    diff &&
    diff.scope.projectId === context.scope.projectId &&
    diff.scope.directoryKey === context.scope.directoryKey &&
    diff.selection.path === view.path &&
    diff.selection.group === view.group &&
    diff.revision === ready?.revision
      ? diff
      : null
  const conflicted = ready?.changes.some((file) => file.conflicted) ?? false
  const writesBlocked =
    busy || !scopeCurrent || refreshing || Boolean(readError) || actionError?.recovery === 'refresh'
  const waitingForBranchScope = Boolean(
    ready &&
    project?.workspace &&
    (ready.branch !== project.workspace.branch || ready.head !== project.workspace.head),
  )

  const showRefreshError = (error: unknown): void => {
    setActionError((previous) => previous ?? refreshIssue(error))
  }

  const syncProject = (revision: string, isCurrent: () => boolean): void => {
    if (syncingRef.current || syncedRevisionRef.current === revision) return
    syncedRevisionRef.current = revision
    syncingRef.current = true
    void refreshRef
      .current()
      .catch((error: unknown) => {
        if (isCurrent()) showRefreshError(error)
      })
      .finally(() => {
        syncingRef.current = false
      })
  }

  const refreshAll = async (): Promise<void> => {
    if (busyRef.current || refreshing) return
    scopeRecoveryRef.current = null
    setRefreshing(true)
    try {
      await refreshRef.current()
      setActionError((previous) => (previous?.recovery === 'refresh' ? null : previous))
    } catch (error) {
      setActionError(refreshIssue(error, actionError?.recovery === 'refresh' ? success : null))
    } finally {
      retryContextRef.current?.()
      reload((value) => value + 1)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (!visible) return
    let active = true
    let running = false
    setLoading(true)
    const load = async (): Promise<void> => {
      if (running || busyRef.current) return
      running = true
      const epoch = readEpoch.current
      const isCurrent = (): boolean => active && epoch === readEpoch.current && !busyRef.current
      let next: GitSnapshot | null = null
      try {
        next = await window.cohort.git.status(context.scope)
        if (!isCurrent()) return
        scopeRecoveryRef.current = null
        if (
          next.state === 'ready' &&
          view.path &&
          next[view.group].some((file) => file.path === view.path)
        ) {
          const patch = await window.cohort.git.diff(
            context.scope,
            { path: view.path, group: view.group },
            next.revision,
          )
          if (!isCurrent()) return
          setSnapshot(next)
          setDiff((previous) =>
            previous?.patch === patch.patch &&
            previous.revision === patch.revision &&
            sameWorkbenchScope(previous.scope, patch.scope) &&
            previous.selection.path === patch.selection.path &&
            previous.selection.group === patch.selection.group &&
            previous.limited === patch.limited &&
            previous.binary === patch.binary
              ? previous
              : patch,
          )
        } else {
          setSnapshot(next)
          setDiff(null)
          if (next.state === 'ready' && view.path)
            change((previous) =>
              previous.path === view.path && previous.group === view.group
                ? { ...previous, path: null }
                : previous,
            )
        }
        if (next.state === 'ready') {
          const previousRevision = lastRevisionRef.current
          lastRevisionRef.current = next.revision
          const currentProject = projectRef.current
          const changedCount = new Set([
            ...next.staged.map((file) => file.path),
            ...next.changes.map((file) => file.path),
          ]).size
          const diverged =
            currentProject !== undefined &&
            (Boolean(currentProject.scanError) ||
              !currentProject.workspace?.repositoryPath ||
              next.branch !== (currentProject.workspace?.branch ?? null) ||
              next.head !== (currentProject.workspace?.head ?? null) ||
              changedCount !== currentProject.changes.length)
          if ((previousRevision !== null && previousRevision !== next.revision) || diverged)
            syncProject(next.revision, isCurrent)
        }
        if (isCurrent()) setReadError(null)
      } catch (error) {
        if (!isCurrent()) return
        if (next) setSnapshot(next)
        const detail = errorMessage(error)
        if (isStaleScopeError(detail) && scopeRecoveryRef.current !== context.scope.sourceId) {
          scopeRecoveryRef.current = context.scope.sourceId
          retryContextRef.current?.()
          void refreshRef.current().catch((error: unknown) => {
            if (isCurrent()) showRefreshError(error)
          })
          return
        }
        setReadError(detail)
      } finally {
        running = false
        if (isCurrent()) setLoading(false)
      }
    }
    void load()
    const timer = setInterval(() => {
      void load()
    }, 3_000)
    const focus = (): void => {
      void load()
    }
    window.addEventListener('focus', focus)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', focus)
    }
  }, [
    context.scope.projectId,
    context.scope.directoryKey,
    context.scope.sourceId,
    visible,
    view.path,
    view.group,
    generation,
  ])

  const startWrite = (): boolean => {
    if (busyRef.current || writesBlocked) return false
    readEpoch.current++
    busyRef.current = true
    setBusy(true)
    setReadError(null)
    setActionError(null)
    setSuccess(null)
    return true
  }
  const finishWrite = (): void => {
    busyRef.current = false
    setBusy(false)
  }

  const mutate = async (mutation: GitMutation): Promise<void> => {
    if (!startWrite()) return
    try {
      await window.cohort.git.mutate(context.scope, mutation)
    } catch (error) {
      const message = errorMessage(error).replace(
        /^Error invoking remote method 'cohort:git-mutate': Error: /,
        '',
      )
      const recovery = message.includes('index.lock')
        ? 'retry'
        : /changed|refresh|changing/i.test(message)
          ? 'refresh'
          : 'terminal'
      setActionError({
        message,
        recovery,
        ...(recovery === 'retry' ? { retry: { mutation, scope: context.scope } } : {}),
      })
      finishWrite()
      reload((value) => value + 1)
      return
    }
    let updated: string
    if (mutation.action === 'commit') {
      change((previous) => ({
        ...previous,
        message: previous.message === mutation.message ? '' : previous.message,
      }))
      updated = 'Committed staged changes locally.'
    } else {
      const group = mutation.action === 'stage' ? 'staged' : 'changes'
      change((previous) =>
        previous.path && mutation.paths.includes(previous.path) ? { ...previous, group } : previous,
      )
      const verb = mutation.action === 'stage' ? 'Staged' : 'Unstaged'
      updated =
        mutation.paths.length === 1
          ? `${verb} ${mutation.paths[0]!.split('/').at(-1)}.`
          : `${verb} ${mutation.paths.length} files.`
    }
    setSuccess(updated)
    try {
      await refresh()
    } catch (error) {
      setActionError(refreshIssue(error, updated))
    } finally {
      lastRevisionRef.current = null
      finishWrite()
      reload((value) => value + 1)
    }
  }

  const commit = (): void => {
    if (busyRef.current || writesBlocked) return
    if (!view.message.trim()) {
      setActionError({ message: 'Enter a commit message before committing.' })
      message.current?.focus()
    } else if (!ready?.staged.length) {
      setActionError({ message: 'Stage at least one change before committing.' })
    } else if (conflicted) {
      setActionError({
        message: 'Resolve the merge conflicts in Terminal or your editor before committing.',
        recovery: 'terminal',
      })
    } else
      void mutate({
        action: 'commit',
        revision: ready.revision,
        ...(ready.stagedRevision ? { stagedRevision: ready.stagedRevision } : {}),
        message: view.message,
      })
  }
  const unavailable = current?.state === 'missing-git' || current?.state === 'not-repository'

  return (
    <section className="git-diffs" aria-label="Git Diffs">
      <GitBranchActions
        snapshot={ready}
        visible={visible}
        disabled={writesBlocked || waitingForBranchScope}
        start={startWrite}
        finish={finishWrite}
        refresh={() => void refreshAll()}
        refreshControl={
          <button
            type="button"
            className={`icon-button${refreshing ? ' refreshing' : ''}`}
            aria-label="Refresh Git Diffs"
            title="Refresh Git Diffs"
            aria-busy={refreshing || undefined}
            disabled={busy || refreshing}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={15} />
          </button>
        }
        terminal={terminal}
        complete={(message, notice) => {
          setSuccess(message)
          setActionError(notice ? { message: notice, recovery: 'terminal' } : null)
          reload((value) => value + 1)
        }}
      >
        {workspacePicker ? (
          workspacePicker(ready ? (ready.branch ?? 'Detached HEAD') : undefined)
        ) : (
          <span className="git-branch-label" title={context.directory}>
            <GitBranch size={14} />
            {ready ? (ready.branch ?? 'Detached HEAD') : 'Source control'}
          </span>
        )}
      </GitBranchActions>
      {readError && (
        <p className="git-error error" role="alert">
          {readError}
        </p>
      )}
      {actionError && (
        <div className="git-action-issue git-error error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <p>{actionError.message}</p>
          {actionError.recovery === 'retry' &&
          actionError.retry &&
          sameWorkbenchScope(actionError.retry.scope, context.scope) ? (
            <button
              type="button"
              disabled={writesBlocked}
              onClick={() => actionError.retry && void mutate(actionError.retry.mutation)}
            >
              Retry
            </button>
          ) : actionError.recovery === 'terminal' ? (
            <button type="button" onClick={terminal}>
              Open Terminal
            </button>
          ) : actionError.recovery ? (
            <button type="button" disabled={busy || refreshing} onClick={() => void refreshAll()}>
              Refresh
            </button>
          ) : null}
        </div>
      )}
      {success && actionError?.recovery !== 'refresh' && (
        <p className="git-success" role="status">
          <Check size={14} />
          {success}
        </p>
      )}
      {!current || unavailable ? (
        <div className="workbench-empty-note git-unavailable" role="status">
          <GitCompareArrows size={30} />
          <h3>
            {!current
              ? loading
                ? 'Loading Git Diffs…'
                : 'Git Diffs unavailable'
              : current.state === 'missing-git'
                ? 'Install Git to view changes'
                : 'This folder is not managed by Git'}
          </h3>
          <p>
            {!current
              ? 'Read changes from the selected working directory.'
              : current.state === 'missing-git'
                ? 'Git is not installed or is not available on the application PATH. Install Git, then restart cohort if needed.'
                : 'Initialize Git in Terminal, or open an existing Git repository or worktree.'}
          </p>
          <div className="git-empty-actions">
            {current?.state === 'missing-git' ? (
              <button
                type="button"
                onClick={() =>
                  void window.cohort
                    .openExternal('https://git-scm.com/downloads')
                    .catch((error: unknown) => report(errorMessage(error)))
                }
              >
                <Download size={15} />
                Install Git
              </button>
            ) : (
              current && (
                <button type="button" onClick={terminal}>
                  <SquareTerminal size={15} />
                  Open Terminal
                </button>
              )
            )}
            <button type="button" disabled={busy || refreshing} onClick={() => void refreshAll()}>
              Check again
            </button>
          </div>
        </div>
      ) : (
        ready && (
          <div className="git-diffs-content">
            <div ref={controlColumn} className="git-control-column" aria-busy={busy}>
              <form
                className="git-commit-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  commit()
                }}
              >
                <label htmlFor={`${id}-message`}>Commit message</label>
                <textarea
                  ref={message}
                  id={`${id}-message`}
                  name="message"
                  rows={3}
                  placeholder="Message (Ctrl/Cmd+Enter to commit)"
                  value={view.message}
                  aria-describedby={`${id}-commit-help`}
                  maxLength={GIT_DIFF_LIMITS.message}
                  required
                  disabled={busy}
                  onChange={(event) =>
                    change((previous) => ({ ...previous, message: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      (event.ctrlKey || event.metaKey) &&
                      !event.altKey &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      event.currentTarget.form?.requestSubmit()
                    }
                  }}
                />
                <button
                  type="submit"
                  className="primary git-commit-button"
                  disabled={
                    writesBlocked || !view.message.trim() || !ready.staged.length || conflicted
                  }
                >
                  <GitCommitHorizontal size={16} />
                  {busy ? 'Updating Git…' : 'Commit staged changes'}
                </button>
                <p id={`${id}-commit-help`}>
                  Staged files only · local commit. Hooks and signing are not run.
                </p>
              </form>
              {conflicted && (
                <p className="git-preview-notice" role="status">
                  Resolve merge conflicts in Terminal or your editor first.
                </p>
              )}
              {(['staged', 'changes'] as const).map((group) => (
                <GitChangeList
                  key={group}
                  group={group}
                  files={ready[group]}
                  view={view}
                  disabled={writesBlocked || conflicted}
                  visible={visible && scopeCurrent}
                  scrollContainer={controlColumn}
                  select={(group, path) => change((previous) => ({ ...previous, group, path }))}
                  mutate={(action, paths, all) => {
                    void mutate({
                      action,
                      paths,
                      revision: ready.revision,
                      ...(all ? { all } : {}),
                    })
                  }}
                />
              ))}
            </div>
            <div className="git-diff-preview">
              {selected ? (
                <>
                  <div className="git-preview-heading">
                    <div>
                      <strong title={selected.path}>{selected.path}</strong>
                      <small>
                        {groupLabels[view.group]} ·{' '}
                        {statusLabels[selected.status] ?? selected.status}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Copy Git diff"
                      title="Copy Git diff"
                      disabled={!preview || preview.limited}
                      onClick={() => {
                        if (preview)
                          void window.cohort
                            .copy(preview.patch)
                            .catch((error: unknown) => report(errorMessage(error)))
                      }}
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                  {preview?.limited ? (
                    <div className="workbench-empty-note" role="status">
                      <FileDiff size={28} />
                      <h3>Diff too large to preview</h3>
                      <p>
                        Previews are limited to 512 KiB and 5,000 lines. Review this file in
                        Terminal.
                      </p>
                      <button type="button" onClick={terminal}>
                        Open Terminal
                      </button>
                    </div>
                  ) : preview ? (
                    <GitDiffPreview diff={preview} />
                  ) : (
                    <div className="workbench-empty-note" role="status">
                      {readError
                        ? 'Diff could not be loaded. Refresh to try again.'
                        : 'Loading diff…'}
                    </div>
                  )}
                </>
              ) : (
                <div className="workbench-empty-note git-diff-welcome" role="status">
                  <GitCompareArrows size={30} />
                  <h3>
                    {ready.staged.length || ready.changes.length
                      ? 'Review your changes'
                      : 'Working tree clean'}
                  </h3>
                  <p>
                    {ready.staged.length || ready.changes.length
                      ? 'Select a file to compare its changes. Stage only what you want to commit.'
                      : 'There are no staged or unstaged changes in this working directory.'}
                  </p>
                </div>
              )}
            </div>
          </div>
        )
      )}
    </section>
  )
}
