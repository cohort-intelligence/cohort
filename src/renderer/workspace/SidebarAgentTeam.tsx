import { AtSign, Bot, MoreHorizontal, Plus, SlidersHorizontal } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentRun, Approval, Discussion, Project, TeamMember } from '../../shared/contracts'
import { agentMessages } from '../../shared/tabs'
import { MESSAGE_STATUS } from '../../shared/conversation-values'
import { TEAM_LIMITS } from '../../shared/team-values'
import { focusWithoutRing, useAnchoredContextMenu } from '../components/ContextMenu'
import { navigateTabs } from '../components/navigateTabs'
import { runPhaseLabel } from './runtime-feedback'

export interface AgentTeamNavigation {
  panelId: string
  memberId: string | undefined
  runs: AgentRun[] | undefined
  approvals: Approval[]
  unreadByAgent?: Record<string, number>
  createBlocked: boolean
  selectAgent(id: string): void
  showHistory(id: string): void
  createAgent(): void
  manageTeam(): void
  configureAgent(memberId: string, source?: HTMLElement): void
  renameAgent(member: TeamMember, name: string): Promise<boolean>
  duplicateAgent(member: TeamMember): void
  saveTemplate(member: TeamMember): void
  removeAgent(member: TeamMember): void
}

interface Props extends AgentTeamNavigation {
  project: Project
  discussion: Discussion | undefined
  blocked: boolean
  disabled: boolean
  hidden: boolean
}

interface InlineRenameState {
  memberId: string
  originalName: string
  value: string
}

export function agentTabId(panelId: string, memberId: string): string {
  return `${panelId}-agent-${encodeURIComponent(memberId)}`
}

export function SidebarAgentTeam({
  panelId,
  project,
  memberId,
  runs,
  approvals,
  discussion,
  blocked,
  createBlocked,
  disabled,
  hidden,
  unreadByAgent = {},
  selectAgent,
  showHistory,
  createAgent,
  manageTeam,
  configureAgent,
  renameAgent,
  duplicateAgent,
  saveTemplate,
  removeAgent,
}: Props) {
  const atLimit = project.team.members.length >= TEAM_LIMITS.members
  const headingId = `${panelId}-team-heading`
  const projectRunning = Boolean(runs?.some((entry) => entry.projectId === project.id))
  const menuDisabled = disabled || blocked
  const teamMutateReason = project.settingsError
    ? 'Resolve repository settings errors before changing the Team.'
    : projectRunning
      ? 'Stop active project work before changing the Team.'
      : blocked || createBlocked
        ? 'Finish the current action before changing the Team.'
        : undefined
  const teamMutateDisabled = Boolean(teamMutateReason)
  const duplicateDisabled = teamMutateDisabled || atLimit
  const duplicateTitle = atLimit
    ? `A Team can contain at most ${TEAM_LIMITS.members} Agents.`
    : teamMutateReason
  const menu = useAnchoredContextMenu({
    items: project.team.members,
    disabled: menuDisabled,
    hidden,
  })
  const [editing, setEditing] = useState<InlineRenameState | null>(null)
  const [renaming, setRenaming] = useState(false)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameSettled = useRef(false)
  const returnFocusTab = useRef<string | null>(null)

  useEffect(() => {
    if (!editing) return
    if (disabled || hidden || !project.team.members.some((item) => item.id === editing.memberId)) {
      renameSettled.current = true
      setEditing(null)
      setRenaming(false)
    }
  }, [disabled, hidden, project.team.members, editing])

  useLayoutEffect(() => {
    if (!editing) {
      if (returnFocusTab.current) {
        const targetId = returnFocusTab.current
        returnFocusTab.current = null
        document.getElementById(targetId)?.focus({ preventScroll: true })
      }
      return
    }
    const input = renameInput.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.select()
  }, [editing?.memberId])

  const startRename = (target: TeamMember): void => {
    renameSettled.current = false
    setRenaming(false)
    setEditing({ memberId: target.id, originalName: target.name, value: target.name })
  }

  const cancelRename = (restoreTabFocus: boolean): void => {
    renameSettled.current = true
    if (restoreTabFocus && editing) returnFocusTab.current = agentTabId(panelId, editing.memberId)
    setEditing(null)
    setRenaming(false)
  }

  const commitRename = async (source: 'enter' | 'blur'): Promise<void> => {
    if (!editing || renaming || renameSettled.current) return
    const target = project.team.members.find((item) => item.id === editing.memberId)
    const trimmed = editing.value.trim()
    if (!target || !trimmed || trimmed === editing.originalName.trim()) {
      cancelRename(source === 'enter')
      return
    }
    renameSettled.current = true
    setRenaming(true)
    const ok = await renameAgent(target, trimmed)
    setRenaming(false)
    if (ok) {
      if (source === 'enter') returnFocusTab.current = agentTabId(panelId, target.id)
      setEditing(null)
    } else if (source === 'blur') {
      setEditing(null)
    } else {
      renameSettled.current = false
      renameInput.current?.focus({ preventScroll: true })
    }
  }

  return (
    <>
      <div className="sidebar-section">
        <span id={headingId} className="eyebrow">
          Project Team
        </span>
        <div className="sidebar-agent-actions">
          <button
            type="button"
            className="icon-button"
            aria-label="Team settings"
            title="Team settings"
            disabled={blocked}
            onClick={manageTeam}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Add team member"
            aria-haspopup="dialog"
            title={
              atLimit
                ? `A Team can contain at most ${TEAM_LIMITS.members} Agents.`
                : 'New Agent for this project'
            }
            disabled={createBlocked || atLimit || Boolean(project.settingsError)}
            onClick={createAgent}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        className="sidebar-agents"
        role="tablist"
        aria-labelledby={headingId}
        aria-orientation="vertical"
        onKeyDown={(event) => navigateTabs(event, false)}
      >
        {project.team.members.map((item) => {
          const isEditing = editing?.memberId === item.id
          const run = runs?.find(
            (entry) => entry.projectId === project.id && entry.memberId === item.id,
          )
          const waiting = approvals.some(
            (entry) => entry.projectId === project.id && entry.memberId === item.id,
          )
          const failed =
            discussion && agentMessages(discussion, item.id).at(-1)?.status === MESSAGE_STATUS.error
          const state = waiting ? 'waiting' : run ? 'running' : failed ? 'failed' : 'available'
          const unread = unreadByAgent[item.id] ?? 0
          const tabId = agentTabId(panelId, item.id)
          const unreadId = `${panelId}-unread-${encodeURIComponent(item.id)}`
          const statusId = `${panelId}-status-${encodeURIComponent(item.id)}`
          const selected = memberId === item.id
          const isMenuOpen = menu.openMenu?.item.id === item.id
          const description = [unread > 0 ? unreadId : '', state !== 'available' ? statusId : '']
            .filter(Boolean)
            .join(' ')
          const label = waiting
            ? 'Needs approval'
            : run
              ? runPhaseLabel(run.phase)
              : failed
                ? 'Failed'
                : 'Available'
          if (isEditing && editing) {
            return (
              <div key={item.id} className="agent-item" role="presentation">
                <div className={`agent-tab-editing ${selected ? 'selected' : ''}`}>
                  <Bot size={14} aria-hidden="true" />
                  <input
                    ref={renameInput}
                    type="text"
                    className="agent-rename-input"
                    aria-label={`Rename ${item.name}`}
                    maxLength={TEAM_LIMITS.memberName}
                    value={editing.value}
                    disabled={renaming}
                    onChange={(event) =>
                      setEditing((current) =>
                        current && current.memberId === item.id
                          ? { ...current, value: event.target.value }
                          : current,
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.stopPropagation()
                        void commitRename('enter')
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        cancelRename(true)
                      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                        event.stopPropagation()
                      }
                    }}
                    onBlur={() => {
                      void commitRename('blur')
                    }}
                  />
                </div>
              </div>
            )
          }
          return (
            <div
              key={item.id}
              className="agent-item"
              role="presentation"
              data-menu-open={isMenuOpen || undefined}
            >
              <button
                id={tabId}
                type="button"
                className={`agent-tab ${selected ? 'selected' : ''}`}
                role="tab"
                aria-label={item.name}
                aria-selected={selected}
                aria-controls={panelId}
                aria-describedby={description || undefined}
                tabIndex={selected ? 0 : -1}
                title={`${item.name} / ${label}`}
                onClick={() => configureAgent(item.id)}
                onContextMenu={(event) => menu.openFromContextMenu(event, item)}
                onKeyDown={(event) => {
                  if (isMenuOpen && event.key === 'ArrowDown') {
                    event.preventDefault()
                    event.stopPropagation()
                    menu.focusFirstMenuItem()
                  }
                }}
              >
                <Bot size={14} aria-hidden="true" />
                <span className="truncate">{item.name}</span>
                {unread > 0 && (
                  <span
                    id={unreadId}
                    className="unread-badge"
                    aria-label={`${unread} unread updates`}
                  >
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
                {state !== 'available' && (
                  <span id={statusId} className={`agent-tab-state ${state}`}>
                    {label}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={!discussion || discussion.archived}
                aria-label={`Ask ${item.name}`}
                title={`Ask ${item.name}`}
                onClick={() => selectAgent(item.id)}
              >
                <AtSign size={15} />
              </button>
              <button
                type="button"
                className="icon-button agent-actions-trigger"
                aria-label={`Agent actions for ${item.name}`}
                title="Agent actions"
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                disabled={menuDisabled}
                {...menu.triggerHandlers(item)}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>
      {menu.renderMenu(
        (target) => `Agent actions for ${target.name}`,
        (target, origin) => (
          <>
            <button
              type="button"
              role="menuitem"
              disabled={blocked}
              onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
              onClick={() => {
                menu.closeMenu(false)
                configureAgent(target.id, origin ?? undefined)
              }}
            >
              Configure Agent
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={teamMutateDisabled}
              title={teamMutateReason}
              onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
              onClick={() => {
                menu.closeMenu(false)
                startRename(target)
              }}
            >
              Rename Agent
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={duplicateDisabled}
              title={duplicateTitle}
              onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
              onClick={() => {
                menu.closeMenu(false)
                duplicateAgent(target)
              }}
            >
              Duplicate Agent
            </button>
            {discussion && (
              <button
                type="button"
                role="menuitem"
                onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                onClick={() => {
                  menu.closeMenu(false)
                  showHistory(target.id)
                }}
              >
                All member history
              </button>
            )}
            {target.id !== project.team.coordinatorId && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                  onClick={() => {
                    menu.closeMenu(false)
                    origin?.focus()
                    saveTemplate(target)
                  }}
                >
                  Save to Agent Library
                </button>
                <div className="context-menu-separator" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  disabled={teamMutateDisabled}
                  title={teamMutateReason}
                  onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                  onClick={() => {
                    menu.closeMenu(false)
                    removeAgent(target)
                  }}
                >
                  Remove Agent
                </button>
              </>
            )}
          </>
        ),
      )}
    </>
  )
}
