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
      <div className="section-heading">
        <h2 id="source-workspace-title">Source workspace</h2>
      </div>
      <p className="mono workspace-path" aria-label="Current source directory">
        {projectDirectory(project)}
      </p>
      <p className="muted">
        Uncommitted changes stay intact when switching branches. Running Agents keep their own
        directories.
      </p>
      {(validation || project.scanError) && (
        <p className="error" role="alert">
          {validation ?? project.scanError}
        </p>
      )}
      {!repository ? (
        <>
          <p>
            This local folder is not a Git working tree. Branch and worktree actions are
            unavailable.
          </p>
          <div className="actions modal-actions">
            <button type="button" autoFocus onClick={() => changeOpen(false)}>
              Close
            </button>
          </div>
        </>
      ) : (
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
          <form
            onSubmit={(event) => {
              event.preventDefault()
              submit(true)
            }}
          >
            <fieldset disabled={busy}>
              {renderSourceWorkspaceFields({ project, form })}
              <div className="actions modal-actions">
                {conflictCommand ? (
                  <>
                    <button type="button" autoFocus onClick={() => changeOpen(false)}>
                      Close
                    </button>
                    <button type="button" className="primary" onClick={forceCheckout}>
                      {busy ? 'Working...' : 'Force checkout'}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => changeOpen(false)}>
                      Cancel
                    </button>
                    {mode === 'select' &&
                      path === project.path &&
                      projectDirectory(project) !== project.path && (
                        <button type="button" onClick={() => openWorktree(project.path)}>
                          Open local folder without checkout
                        </button>
                      )}
                    {mode === 'branch' && (
                      <button
                        type="button"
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
                        onClick={() => openWorktree(existingOccupied.path)}
                      >
                        Open existing worktree
                      </button>
                    ) : (
                      <button type="submit" className="primary">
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
                )}
              </div>
            </fieldset>
          </form>
        </>
      )}
    </dialog>
  )
}
