import type { Project, WorkspaceCommand } from '../../shared/contracts'

import { projectDirectory } from '../../shared/project-workspace'
import { useSourceWorkspaceForm } from './useSourceWorkspaceForm'
import { renderSourceWorkspaceFields } from './SourceWorkspaceFields'
import { useNativeDialog } from '../components/useNativeDialog'
export interface SourceWorkspaceDialogProps {
  project: Project
  open: boolean
  blocked: boolean
  changeOpen(open: boolean): void
  runCommand(command: WorkspaceCommand): Promise<void>
}
export function SourceWorkspaceDialog({
  project,
  changeOpen,
  runCommand,
}: SourceWorkspaceDialogProps) {
  const dialogRef = useNativeDialog()
  const form = useSourceWorkspaceForm({ project, runCommand, changeOpen })
  const {
    busy,
    validation,
    conflictCommand,
    mode,
    setMode,
    path,
    repository,
    occupied,
    existingOccupied,
    openWorktree,
    forceCheckout,
    submit,
  } = form
  const closeLabel = !repository || conflictCommand ? 'Close' : 'Cancel'

  return (
    <dialog
      ref={dialogRef}
      className="modal source-workspace-dialog"
      aria-labelledby="source-workspace-title"
      closedby={busy ? 'none' : 'any'}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      onClose={() => changeOpen(false)}
    >
      <form
        className="source-workspace-frame"
        onSubmit={(event) => {
          event.preventDefault()
          if (repository) submit(true)
        }}
      >
        <header className="source-workspace-header">
          <h2 id="source-workspace-title">Source workspace</h2>
          <p className="mono workspace-path" aria-label="Current source directory">
            {projectDirectory(project)}
          </p>
        </header>
        <div className="source-workspace-body">
          {(validation || project.scanError) && (
            <p className="error" role="alert">
              {validation ?? project.scanError}
            </p>
          )}
          {repository ? (
            <>
              <nav className="segmented" aria-label="Workspace actions">
                {(
                  [
                    ['select', 'Choose workspace'],
                    ['branch', 'New branch'],
                    ['worktree', 'New worktree'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={mode === value ? 'selected' : ''}
                    aria-pressed={mode === value}
                    disabled={busy}
                    onClick={() => setMode(value)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <fieldset disabled={busy}>{renderSourceWorkspaceFields({ project, form })}</fieldset>
            </>
          ) : (
            <p>
              This local folder is not a Git working tree. Branch and worktree actions are
              unavailable.
            </p>
          )}
        </div>
        <footer className="actions modal-actions source-workspace-footer">
          <button
            key={closeLabel}
            type="button"
            autoFocus={closeLabel === 'Close'}
            disabled={busy}
            onClick={() => changeOpen(false)}
          >
            {closeLabel}
          </button>
          {repository &&
            (conflictCommand ? (
              <button type="button" className="primary" disabled={busy} onClick={forceCheckout}>
                {busy ? 'Working...' : 'Force checkout'}
              </button>
            ) : (
              <>
                {mode === 'select' &&
                  path === project.path &&
                  projectDirectory(project) !== project.path && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openWorktree(project.path)}
                    >
                      Open local folder without checkout
                    </button>
                  )}
                {mode === 'branch' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(event) => {
                      if (event.currentTarget.form?.reportValidity()) submit(false)
                    }}
                  >
                    Create branch
                  </button>
                )}
                {existingOccupied && mode === 'worktree' ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => openWorktree(existingOccupied.path)}
                  >
                    Open existing worktree
                  </button>
                ) : (
                  <button type="submit" className="primary" disabled={busy}>
                    {busy
                      ? 'Working...'
                      : mode === 'select'
                        ? occupied && path === project.path
                          ? 'Open existing worktree'
                          : path === project.path
                            ? 'Use local branch'
                            : 'Use worktree'
                        : mode === 'branch'
                          ? 'Create and switch'
                          : 'Create worktree'}
                  </button>
                )}
              </>
            ))}
        </footer>
      </form>
    </dialog>
  )
}
