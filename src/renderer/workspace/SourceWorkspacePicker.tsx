import { GitBranch } from 'lucide-react'
import type { Project, WorkspaceCommand } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { projectDirectory, workspaceLabel } from '../../shared/project-workspace'

export interface SourceWorkspaceTriggerProps {
  project: Project
  blocked: boolean
  branch?: string | null
  className?: string
  changeOpen(open: boolean): void
  command(command: WorkspaceCommand): Promise<boolean>
}

export function SourceWorkspacePicker({
  project,
  blocked,
  branch,
  className = 'source-workspace-button',
  changeOpen,
  command,
}: SourceWorkspaceTriggerProps) {
  const local = projectDirectory(project) === project.path
  const currentBranch = branch !== undefined ? branch : project.branch
  return (
    <button
      type="button"
      className={className}
      aria-label="Choose source workspace"
      title={project.workspace ? workspaceLabel(project.workspace) : project.path}
      aria-haspopup="dialog"
      disabled={blocked}
      onClick={() => {
        void command({ type: COMMAND.refresh, projectId: project.id }).then(() => changeOpen(true))
      }}
    >
      <GitBranch size={14} />
      <span>{project.scanError ? 'Unavailable' : (currentBranch ?? 'Local folder')}</span>
      <span className="muted">{local ? 'Local folder' : 'Worktree'}</span>
    </button>
  )
}
