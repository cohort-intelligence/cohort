import { ArrowLeft, ChevronRight, FolderGit2, FolderOpen, GitBranch } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Project, WorkspaceCommand } from '../../shared/contracts'

import { projectDirectory } from '../../shared/project-workspace'
import { useNativeDialog } from '../components/useNativeDialog'
import { useSourceWorkspaceForm } from './useSourceWorkspaceForm'
import { renderSourceWorkspaceFields } from './SourceWorkspaceFields'

const workspaceActions = {
  select: { label: 'Choose workspace', Icon: FolderOpen },
  branch: { label: 'New branch', Icon: GitBranch },
  worktree: { label: 'New worktree', Icon: FolderGit2 },
}
const modes = ['select', 'branch', 'worktree'] as const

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
  const [choosingAction, setChoosingAction] = useState(true)
  const actionButton = useRef<HTMLButtonElement>(null)
  const stepHeading = useRef<HTMLHeadingElement>(null)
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
  const showForm = repository && !choosingAction
  const closeLabel = !repository || (showForm && conflictCommand) ? 'Close' : 'Cancel'
  const feedback = (showForm ? validation : null) ?? project.scanError

  useLayoutEffect(() => {
    if (showForm) stepHeading.current?.focus()
    else actionButton.current?.focus()
  }, [showForm])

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
          if (showForm) submit(true)
        }}
      >
        <header className="source-workspace-header">
          <h2 id="source-workspace-title">Source workspace</h2>
          <p className="mono workspace-path" aria-label="Current source directory">
            {projectDirectory(project)}
          </p>
        </header>
        <div className="source-workspace-body">
          {feedback && (
            <p className="error" role="alert">
              {feedback}
            </p>
          )}
          {!repository ? (
            <p>
              This local folder is not a Git working tree. Branch and worktree actions are
              unavailable.
            </p>
          ) : showForm ? (
            <>
              <h3 ref={stepHeading} tabIndex={-1}>
                {workspaceActions[mode].label}
              </h3>
              <fieldset disabled={busy}>{renderSourceWorkspaceFields({ project, form })}</fieldset>
            </>
          ) : (
            <div className="source-workspace-choices" role="group" aria-label="Workspace actions">
              {modes.map((value) => {
                const { label, Icon } = workspaceActions[value]
                return (
                  <button
                    key={value}
                    ref={mode === value ? actionButton : undefined}
                    type="button"
                    onClick={() => {
                      setMode(value)
                      setChoosingAction(false)
                    }}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>{label}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                )
              })}
            </div>
          )}
        </div>
        <footer className="actions modal-actions source-workspace-footer">
          {showForm && (
            <button
              type="button"
              className="source-workspace-back"
              disabled={busy}
              onClick={() => setChoosingAction(true)}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              Back
            </button>
          )}
          <button
            key={closeLabel}
            type="button"
            autoFocus={closeLabel === 'Close'}
            disabled={busy}
            onClick={() => changeOpen(false)}
          >
            {closeLabel}
          </button>
          {showForm &&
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
