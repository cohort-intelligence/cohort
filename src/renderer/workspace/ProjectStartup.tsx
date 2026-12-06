import { useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  FolderGit2,
  GitBranch,
  MessageSquarePlus,
  RefreshCw,
} from 'lucide-react'
import { COMMAND } from '../../shared/command-types'
import {
  errorMessage,
  type Discussion,
  type Project,
  type WorkspaceCommand,
} from '../../shared/contracts'
import { DISCUSSION_LIMITS } from '../../shared/conversation-values'
import { projectDirectory } from '../../shared/project-workspace'
import { useAsyncAction } from '../components/useAsyncAction'
import { renderSourceWorkspaceFields } from './SourceWorkspaceFields'
import { useSourceWorkspaceForm } from './useSourceWorkspaceForm'
import { projectStartupState } from './project-startup'
import './project-startup.css'

interface Props {
  project: Project
  discussions: Discussion[]
  pending: boolean
  createDiscussion(focus?: boolean): Promise<void>
  selectDiscussion(id: string): void
  runCommand(command: WorkspaceCommand): Promise<void>
  openWorkspacePicker(): void
}

function InlineGitForm({
  project,
  mode,
  submitLabel,
  runCommand,
  onSuccess,
  cancel,
}: {
  project: Project
  mode: 'branch' | 'worktree'
  submitLabel: string
  runCommand(command: WorkspaceCommand): Promise<void>
  onSuccess(): Promise<void>
  cancel(): void
}) {
  const form = useSourceWorkspaceForm({
    project,
    initialMode: mode,
    runCommand,
    changeOpen: (open) => {
      if (!open) cancel()
    },
    onSuccess,
  })
  const {
    busy,
    validation,
    conflictCommand,
    existingOccupied,
    openWorktree,
    forceCheckout,
    submit,
  } = form

  return (
    <form
      className="project-startup-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit(true)
      }}
    >
      {validation && (
        <p className="error" role="alert">
          {validation}
        </p>
      )}
      <fieldset disabled={busy}>
        {renderSourceWorkspaceFields({ project, form })}
        <div className="project-startup-form-actions">
          {conflictCommand ? (
            <>
              <button type="button" onClick={cancel}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={forceCheckout}>
                {busy ? 'Working...' : 'Force checkout & start'}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={cancel}>
                Cancel
              </button>
              {existingOccupied && mode === 'worktree' ? (
                <button
                  type="button"
                  className="primary"
                  onClick={() => openWorktree(existingOccupied.path)}
                >
                  Open existing worktree & start
                </button>
              ) : (
                <button type="submit" className="primary">
                  {busy ? 'Working...' : submitLabel}
                </button>
              )}
            </>
          )}
        </div>
      </fieldset>
    </form>
  )
}

export function ProjectStartup({
  project,
  discussions,
  pending,
  createDiscussion,
  selectDiscussion,
  runCommand,
  openWorkspacePicker,
}: Props) {
  const state = projectStartupState(project)
  const directory = projectDirectory(project)
  const activeDiscussions = discussions.filter((item) => !item.archived)
  const discussionLimitReached = activeDiscussions.length >= DISCUSSION_LIMITS.active
  const [expanded, setExpanded] = useState<'worktree' | 'branch' | null>(null)
  const [initError, setInitError] = useState<string | null>(null)
  const [initializedBranch, setInitializedBranch] = useState<string | null>(null)
  const { busy: initializing, execute: runInit } = useAsyncAction({
    onStart: () => {
      setInitError(null)
    },
    onError: (failure) => setInitError(errorMessage(failure)),
  })
  const memberCount = project.team.members.length
  const teamSummary = `${memberCount} ${memberCount === 1 ? 'Agent' : 'Agents'}`
  const changesSummary =
    project.changes.length === 0
      ? 'Clean working tree'
      : `${project.changes.length} uncommitted ${project.changes.length === 1 ? 'change' : 'changes'}`
  const startDisabled = pending || initializing || discussionLimitReached
  const startLabel = state.currentBranch ? `Start here on ${state.currentBranch}` : 'Start here'

  const toggleForm = (mode: 'worktree' | 'branch') => {
    setExpanded((current) => (current === mode ? null : mode))
  }

  const initializeGit = () => {
    void runInit(async () => {
      await runCommand({ type: COMMAND.initGitRepository, projectId: project.id })
      setInitializedBranch('initialized')
    })
  }

  return (
    <div className="project-startup-scroll">
      <section className="project-startup" aria-label="Project startup">
        <header className="project-startup-header">
          <h1>{project.name}</h1>
          <p className="project-startup-path mono">{directory}</p>
          <div className="project-startup-meta">
            {state.isRepository ? (
              <>
                <span className="project-startup-chip">
                  <GitBranch size={12} aria-hidden="true" />
                  {state.currentBranch ??
                    (state.hasCommittedHead ? 'Detached HEAD' : 'No commits yet')}
                </span>
                <span>{state.isWorktree ? 'Worktree' : 'Local folder'}</span>
                <span>·</span>
                <span>{changesSummary}</span>
                {state.inGitOperation && (
                  <span className="project-startup-chip warning">
                    {project.gitOperation} in progress
                  </span>
                )}
                <span>·</span>
                <span>{teamSummary}</span>
              </>
            ) : (
              <>
                <span className="project-startup-chip">Not a Git repository</span>
                <span>Local folder</span>
                <span>·</span>
                <span>{teamSummary}</span>
              </>
            )}
          </div>
        </header>

        {project.scanError && (
          <p className="error" role="alert">
            {project.scanError}
          </p>
        )}

        {initializedBranch && state.isRepository && (
          <p className="project-startup-notice" role="status">
            Git repository initialized{state.currentBranch ? ` on ${state.currentBranch}` : ''}. No
            commits were created; branches and worktrees unlock after your first commit.
          </p>
        )}

        {state.isRepository ? (
          <div>
            <p className="project-startup-section-label">Choose how to start</p>
            <div className="project-startup-cards">
              <div className={`project-startup-card${expanded === 'worktree' ? ' expanded' : ''}`}>
                <button
                  type="button"
                  className="project-startup-card-trigger"
                  aria-expanded={expanded === 'worktree'}
                  disabled={!state.canCreateWorktree || startDisabled}
                  onClick={() => toggleForm('worktree')}
                >
                  <span className="project-startup-card-mark" aria-hidden="true">
                    <FolderGit2 size={16} />
                  </span>
                  <span className="project-startup-card-copy">
                    <span className="project-startup-card-title-row">
                      <span className="project-startup-card-title">Create a new worktree</span>
                      {state.recommended === 'worktree' && (
                        <span className="project-startup-badge">Recommended</span>
                      )}
                    </span>
                    <span className="project-startup-card-detail">
                      {state.canCreateWorktree
                        ? 'Isolated folder and branch; keeps current edits untouched'
                        : 'Available after the first commit'}
                    </span>
                  </span>
                  <ChevronRight
                    size={15}
                    className="project-startup-card-arrow"
                    aria-hidden="true"
                  />
                </button>
                {expanded === 'worktree' && (
                  <InlineGitForm
                    key={`${project.id}:worktree`}
                    project={project}
                    mode="worktree"
                    submitLabel="Create worktree & start"
                    runCommand={runCommand}
                    onSuccess={() => createDiscussion()}
                    cancel={() => setExpanded(null)}
                  />
                )}
              </div>

              <div className={`project-startup-card${expanded === 'branch' ? ' expanded' : ''}`}>
                <button
                  type="button"
                  className="project-startup-card-trigger"
                  aria-expanded={expanded === 'branch'}
                  disabled={!state.canCreateBranch || startDisabled}
                  onClick={() => toggleForm('branch')}
                >
                  <span className="project-startup-card-mark" aria-hidden="true">
                    <GitBranch size={16} />
                  </span>
                  <span className="project-startup-card-copy">
                    <span className="project-startup-card-title-row">
                      <span className="project-startup-card-title">Create a new branch</span>
                      {state.recommended === 'branch' && (
                        <span className="project-startup-badge">Recommended</span>
                      )}
                    </span>
                    <span className="project-startup-card-detail">
                      {!state.hasCommittedHead
                        ? 'Available after the first commit'
                        : state.inGitOperation
                          ? `Unavailable while ${project.gitOperation} is in progress`
                          : `Switch this folder to a new branch from ${state.currentBranch ?? 'HEAD'}`}
                    </span>
                  </span>
                  <ChevronRight
                    size={15}
                    className="project-startup-card-arrow"
                    aria-hidden="true"
                  />
                </button>
                {expanded === 'branch' && (
                  <InlineGitForm
                    key={`${project.id}:branch`}
                    project={project}
                    mode="branch"
                    submitLabel="Create branch & start"
                    runCommand={runCommand}
                    onSuccess={() => createDiscussion()}
                    cancel={() => setExpanded(null)}
                  />
                )}
              </div>

              <div className="project-startup-card">
                <button
                  type="button"
                  className="project-startup-card-trigger"
                  disabled={startDisabled}
                  onClick={() => void createDiscussion()}
                >
                  <span className="project-startup-card-mark" aria-hidden="true">
                    <MessageSquarePlus size={16} />
                  </span>
                  <span className="project-startup-card-copy">
                    <span className="project-startup-card-title-row">
                      <span className="project-startup-card-title">{startLabel}</span>
                      {state.recommended === 'here' && (
                        <span className="project-startup-badge">Recommended</span>
                      )}
                    </span>
                    <span className="project-startup-card-detail">
                      {!state.hasCommittedHead
                        ? 'No commits yet · work directly in this folder'
                        : 'Work directly in this folder without switching branches'}
                    </span>
                  </span>
                  <ArrowRight size={15} className="project-startup-card-arrow" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="project-startup-cards">
            <div className="project-startup-init-card">
              <div className="project-startup-init-heading">
                <span className="project-startup-card-mark" aria-hidden="true">
                  <GitBranch size={16} />
                </span>
                <div className="project-startup-card-copy">
                  <span className="project-startup-card-title">Initialize Git repository</span>
                  <span className="project-startup-card-detail">
                    Enable branches, isolated worktrees, and Git Diff review for this folder. Runs
                    git init without creating any commits.
                  </span>
                </div>
              </div>
              {initError && (
                <p className="error" role="alert">
                  {initError}
                </p>
              )}
              <div className="project-startup-init-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={initializing || pending}
                  onClick={initializeGit}
                >
                  <GitBranch size={14} aria-hidden="true" />
                  {initializing ? 'Initializing...' : 'Initialize Git repository'}
                </button>
              </div>
            </div>

            <div className="project-startup-card">
              <button
                type="button"
                className="project-startup-card-trigger"
                disabled={startDisabled}
                onClick={() => void createDiscussion()}
              >
                <span className="project-startup-card-mark" aria-hidden="true">
                  <MessageSquarePlus size={16} />
                </span>
                <span className="project-startup-card-copy">
                  <span className="project-startup-card-title">Start in local folder</span>
                  <span className="project-startup-card-detail">
                    Begin a discussion without version control
                  </span>
                </span>
                <ArrowRight size={15} className="project-startup-card-arrow" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {state.isRepository && (project.worktrees?.length ?? 0) > 1 && (
          <div className="project-startup-secondary">
            <button type="button" disabled={pending} onClick={openWorkspacePicker}>
              <RefreshCw size={14} aria-hidden="true" />
              Switch existing worktree…
            </button>
          </div>
        )}

        {activeDiscussions.length > 0 && (
          <div>
            <p className="project-startup-section-label">Recent discussions</p>
            <div className="project-startup-recent">
              {activeDiscussions.slice(0, 3).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="project-startup-recent-item"
                  onClick={() => selectDiscussion(item.id)}
                >
                  <span className="truncate">{item.title}</span>
                  <ArrowRight size={13} className="muted" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
