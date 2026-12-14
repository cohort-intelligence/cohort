import {
  FolderOpen,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Users,
} from 'lucide-react'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Discussion, Project } from '../../shared/contracts'
import { BrandMark } from '../components/BrandMark'
import { isPersonal } from '../../shared/personal'
import { SidebarAgentTeam, type AgentTeamNavigation } from './SidebarAgentTeam'
import { SidebarDiscussions } from './SidebarDiscussions'

interface Props {
  hasPersonal: boolean
  projectHomeOpen: boolean
  browseProjects(): void
  selectPersonal(): Promise<boolean>
  project: Project | undefined
  discussions: Discussion[]
  discussionId: string | undefined
  unreadByDiscussion?: Record<string, boolean>
  agentTeam: AgentTeamNavigation
  collapsed: boolean
  toggleCollapsed(): void
  pending: boolean
  createDiscussion(): void
  selectDiscussion(id: string): void
  renameDiscussion(discussion: Discussion): void
  archiveDiscussion(discussion: Discussion): void
  deleteDiscussion(discussion: Discussion): void
  settingsOpen: boolean
  settingsDisabled: boolean
  navigationDisabled: boolean
  settingsButton: RefObject<HTMLButtonElement | null>
  openSettings(): void
  updateAvailable?: boolean
  updateVersion?: string
}

export function WorkspaceSidebar({
  hasPersonal,
  projectHomeOpen,
  browseProjects,
  selectPersonal,
  project,
  discussions,
  discussionId,
  unreadByDiscussion = {},
  agentTeam,
  collapsed,
  toggleCollapsed,
  pending,
  createDiscussion,
  selectDiscussion,
  renameDiscussion,
  archiveDiscussion,
  deleteDiscussion,
  settingsOpen,
  settingsDisabled,
  navigationDisabled,
  settingsButton,
  openSettings,
  updateAvailable = false,
  updateVersion,
}: Props) {
  const personal = isPersonal(project)
  const hasTeam = Boolean(project && !personal && !projectHomeOpen)
  const settingsTitle = updateAvailable
    ? updateVersion
      ? `Settings — Update available (v${updateVersion.replace(/^v/i, '')})`
      : 'Settings — Update available'
    : 'Settings'
  const activeAgent = project?.team.members.find((member) => member.id === agentTeam.memberId)
  const teamSection = useRef<HTMLDivElement>(null)
  const focusTeamOnExpand = useRef(false)
  useLayoutEffect(() => {
    if (collapsed || !focusTeamOnExpand.current) return
    focusTeamOnExpand.current = false
    teamSection.current
      ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      ?.focus()
  }, [collapsed])
  const navigationMode = projectHomeOpen || !personal ? 'project' : 'instant'
  const enterInstant = (): void => {
    void selectPersonal()
  }
  const modeTabs = (
    <nav
      className="workspace-mode-tabs"
      aria-label="Workspace navigation"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        )
        const index = tabs.findIndex((tab) => tab === event.target)
        if (index < 0) return
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : event.key === 'ArrowRight'
                ? (index + 1) % tabs.length
                : event.key === 'ArrowLeft'
                  ? (index + tabs.length - 1) % tabs.length
                  : -1
        if (next < 0) return
        event.preventDefault()
        tabs[next]!.focus()
      }}
    >
      {hasPersonal && (
        <button
          type="button"
          aria-current={navigationMode === 'instant' ? 'page' : undefined}
          disabled={navigationDisabled || pending}
          onClick={enterInstant}
        >
          <MessageSquare size={14} aria-hidden="true" />
          <span>Instant</span>
        </button>
      )}
      <button
        type="button"
        aria-current={navigationMode === 'project' ? 'page' : undefined}
        title={!personal && !projectHomeOpen ? 'Switch project or open folder' : undefined}
        disabled={navigationDisabled || pending}
        onClick={browseProjects}
      >
        <FolderOpen size={14} aria-hidden="true" />
        <span>Project</span>
      </button>
    </nav>
  )
  const conversationNavigation = project && (
    <>
      <SidebarDiscussions
        personal={personal}
        discussions={discussions}
        discussionId={discussionId}
        unreadByDiscussion={unreadByDiscussion}
        pending={pending}
        settingsOpen={settingsOpen}
        disabled={navigationDisabled}
        hidden={projectHomeOpen}
        createDiscussion={createDiscussion}
        selectDiscussion={selectDiscussion}
        rename={renameDiscussion}
        archive={archiveDiscussion}
        deleteDiscussion={deleteDiscussion}
      />
      {!personal && (
        <div className="sidebar-project-team" ref={teamSection} hidden={settingsOpen}>
          <SidebarAgentTeam
            {...agentTeam}
            project={project}
            discussion={discussions.find((item) => item.id === discussionId)}
            blocked={settingsDisabled}
            disabled={navigationDisabled}
            hidden={projectHomeOpen || settingsOpen}
          />
        </div>
      )}
    </>
  )
  const brand = (
    <div className={collapsed ? 'brand brand-collapsed' : 'brand'}>
      {collapsed ? <BrandMark symbol /> : <BrandMark />}
    </div>
  )
  if (collapsed)
    return (
      <>
        {brand}
        <aside className="sidebar collapsed" aria-label="Collapsed project navigation">
          {hasPersonal && (
            <button
              className="icon-button workspace-mode-entry"
              aria-label="Instant"
              aria-current={navigationMode === 'instant' && !settingsOpen ? 'page' : undefined}
              title="Instant"
              disabled={navigationDisabled || pending}
              onClick={enterInstant}
            >
              <MessageSquare size={19} aria-hidden="true" />
            </button>
          )}
          <button
            className="icon-button workspace-mode-entry"
            aria-label="Project"
            aria-current={navigationMode === 'project' && !settingsOpen ? 'page' : undefined}
            title={!personal && !projectHomeOpen ? 'Project — Switch or open folder' : 'Project'}
            disabled={navigationDisabled || pending}
            onClick={browseProjects}
          >
            <FolderOpen size={19} aria-hidden="true" />
          </button>
          {hasTeam && !settingsOpen && (
            <button
              type="button"
              className="icon-button sidebar-team-entry"
              aria-label="Show Project Team"
              title={
                activeAgent
                  ? `Show Project Team / ${activeAgent.name} selected`
                  : 'Show Project Team'
              }
              disabled={navigationDisabled}
              onClick={() => {
                focusTeamOnExpand.current = true
                toggleCollapsed()
              }}
            >
              <Users size={18} aria-hidden="true" />
            </button>
          )}
          <footer className="sidebar-footer">
            <button
              type="button"
              className="icon-button sidebar-expand-button"
              aria-label="Expand project navigation"
              title="Expand project navigation"
              disabled={navigationDisabled}
              onClick={toggleCollapsed}
            >
              <PanelLeftOpen size={18} aria-hidden="true" />
            </button>
            <button
              ref={settingsButton}
              className="icon-button"
              aria-label="Settings"
              title={settingsTitle}
              aria-pressed={settingsOpen}
              data-update-available={updateAvailable ? 'true' : undefined}
              disabled={settingsDisabled}
              onClick={openSettings}
            >
              <Settings size={19} aria-hidden="true" />
              {updateAvailable && <span className="update-indicator" aria-hidden="true" />}
            </button>
          </footer>
        </aside>
      </>
    )
  return (
    <>
      {brand}
      <aside className="sidebar">
        <fieldset className="sidebar-content" disabled={navigationDisabled}>
          {modeTabs}
          <div className={hasTeam ? 'project-navigation' : undefined} hidden={projectHomeOpen}>
            {conversationNavigation}
          </div>
        </fieldset>
        <footer className="sidebar-footer">
          <button
            type="button"
            className="sidebar-collapse-button"
            aria-label="Collapse project navigation"
            title="Collapse project navigation"
            disabled={navigationDisabled}
            onClick={toggleCollapsed}
          >
            <PanelLeftClose size={15} aria-hidden="true" />
            <span>Collapse</span>
          </button>
          <button
            ref={settingsButton}
            className={`icon-button settings-entry ${settingsOpen ? 'active' : ''}`}
            aria-label="Settings"
            title={settingsTitle}
            aria-pressed={settingsOpen}
            data-update-available={updateAvailable ? 'true' : undefined}
            disabled={settingsDisabled}
            onClick={openSettings}
          >
            <Settings size={16} aria-hidden="true" />
            {updateAvailable && <span className="update-indicator" aria-hidden="true" />}
          </button>
        </footer>
      </aside>
    </>
  )
}
