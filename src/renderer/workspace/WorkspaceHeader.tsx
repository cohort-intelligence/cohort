import { ArrowLeft, ChevronDown, Folder } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Discussion } from '../../shared/contracts'

interface Props {
  title?: string
  hideTitle?: boolean
  hidden?: boolean
  projectName: string | undefined
  folderName?: string
  folderPath?: string
  onSwitchProject?: () => void
  switchProjectDisabled?: boolean
  workspaceControl?: ReactNode
  toolsControl?: ReactNode
  toolHeader?: ReactNode
  workbenchMode?: 'split' | 'compact' | 'expanded'
  discussion: Discussion | undefined
  sectionTitle?: string
  back?: () => void
}

export function WorkspaceHeader({
  title,
  hideTitle = false,
  hidden,
  projectName,
  folderName,
  folderPath,
  onSwitchProject,
  switchProjectDisabled = false,
  workspaceControl,
  toolsControl,
  toolHeader,
  workbenchMode,
  discussion,
  sectionTitle,
  back,
}: Props) {
  const folder = folderName ? (
    onSwitchProject ? (
      <button
        type="button"
        className="header-folder"
        aria-label={`Switch project (${folderName})`}
        title={`${folderPath ?? folderName}\nSwitch project or open folder`}
        disabled={switchProjectDisabled}
        onClick={onSwitchProject}
      >
        <Folder size={13} aria-hidden="true" />
        <span>{folderName}</span>
        <ChevronDown size={11} className="header-folder-chevron" aria-hidden="true" />
      </button>
    ) : (
      <span className="header-folder" title={folderPath ?? folderName}>
        <Folder size={13} aria-hidden="true" />
        <span>{folderName}</span>
      </span>
    )
  ) : null
  return (
    <header className="workspace-header" data-workbench-mode={workbenchMode} hidden={hidden}>
      <div className="workspace-header-main">
        <div className="header-title">
          {hideTitle ? null : title ? (
            <strong>{title}</strong>
          ) : discussion ? (
            <>
              {folder}
              {workspaceControl}
              {folder && (
                <span className="separator" aria-hidden="true">
                  /
                </span>
              )}
              <strong>{sectionTitle ?? discussion.title}</strong>
              {discussion.archived && <span className="badge">Archived / read-only</span>}
            </>
          ) : folder ? (
            <>
              {folder}
              {workspaceControl}
            </>
          ) : (
            <>
              <span className="muted">{projectName ?? 'Your projects'}</span>
              {workspaceControl}
              <span className="separator">/</span>
              <strong>{sectionTitle ?? 'Workspace'}</strong>
            </>
          )}
        </div>
        <div className="header-actions">
          {back && (
            <button className="icon-button" onClick={back}>
              <ArrowLeft size={16} />
              <span>Back to discussion</span>
            </button>
          )}
          {toolsControl}
        </div>
      </div>
      {toolHeader}
    </header>
  )
}
