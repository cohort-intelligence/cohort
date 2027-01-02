import { Archive, ChevronRight, MessageSquare, MoreHorizontal, Plus } from 'lucide-react'
import { useRef } from 'react'
import type { AgentRun, Approval, Discussion } from '../../shared/contracts'
import { DISCUSSION_LIMITS, DISCUSSION_STATUS } from '../../shared/conversation-values'
import { focusWithoutRing, useAnchoredContextMenu } from '../components/ContextMenu'
import { approvalWaitingLabel } from './runtime-feedback'

interface Props {
  personal: boolean
  runs: AgentRun[] | undefined
  approvals: Approval[]
  discussions: Discussion[]
  discussionId: string | undefined
  unreadByDiscussion: Record<string, boolean>
  pending: boolean
  settingsOpen: boolean
  disabled: boolean
  hidden: boolean
  createDiscussion(): void
  selectDiscussion(id: string): void
  rename(discussion: Discussion): void
  archive(discussion: Discussion): void
  deleteDiscussion(discussion: Discussion): void
}

function discussionActivity(item: Discussion, runs: AgentRun[], approvals: Approval[]) {
  if (item.status === DISCUSSION_STATUS.stopping) return 'Stopping'
  const matches = (entry: AgentRun | Approval) =>
    entry.projectId === item.projectId && entry.discussionId === item.id
  const waiting = approvalWaitingLabel(approvals.filter(matches))
  if (waiting) return waiting
  const working = runs.filter(matches).length
  if (working) return `${working} working`
  if (item.status === DISCUSSION_STATUS.running) return 'Working'
  return item.error ? 'Failed' : ''
}

export function SidebarDiscussions({
  personal,
  runs = [],
  approvals,
  discussions,
  discussionId,
  unreadByDiscussion,
  pending,
  settingsOpen,
  disabled,
  hidden,
  createDiscussion,
  selectDiscussion,
  rename,
  archive,
  deleteDiscussion,
}: Props) {
  const list = useRef<HTMLElement>(null)
  const activeDiscussions = discussions.filter((item) => !item.archived)
  const archivedDiscussions = discussions.filter((item) => item.archived)
  const menu = useAnchoredContextMenu({
    items: discussions,
    disabled,
    hidden,
    scrollContainer: list,
  })

  return (
    <>
      <div className="sidebar-section">
        <span className="eyebrow">{personal ? 'Chats' : 'Discussions'}</span>
        <button
          className="icon-button"
          aria-label={personal ? 'New chat' : 'New discussion'}
          disabled={pending || activeDiscussions.length >= DISCUSSION_LIMITS.active}
          onClick={createDiscussion}
        >
          <Plus size={16} />
        </button>
      </div>
      <nav
        ref={list}
        className="discussion-list"
        aria-label={personal ? 'Instant conversations' : 'Project discussions'}
        onScroll={(event) => {
          // A scroll to the invoked row may have queued this event before the menu opened.
          menu.handleScroll(event.currentTarget.scrollTop)
        }}
      >
        {activeDiscussions.map((item) => {
          const isMenuOpen = menu.openMenu?.item.id === item.id
          const unread = unreadByDiscussion[item.id]
          const activity = discussionActivity(item, runs, approvals)
          const status = [activity, unread && 'Unread updates'].filter(Boolean).join(' · ')
          const statusId = status ? `discussion-status-${encodeURIComponent(item.id)}` : undefined
          return (
            <div className="discussion-item" data-menu-open={isMenuOpen || undefined} key={item.id}>
              <button
                type="button"
                className={`discussion-row ${discussionId === item.id && !settingsOpen ? 'active' : ''}`}
                aria-current={discussionId === item.id && !settingsOpen ? 'page' : undefined}
                aria-label={item.title}
                aria-describedby={statusId}
                onClick={() => selectDiscussion(item.id)}
                onContextMenu={(event) => menu.openFromContextMenu(event, item)}
                onKeyDown={(event) => {
                  if (isMenuOpen && event.key === 'ArrowDown') {
                    event.preventDefault()
                    menu.focusFirstMenuItem()
                  }
                }}
              >
                <MessageSquare size={14} />
                <span className="discussion-label">
                  <span className="truncate">{item.title}</span>
                  {status && (
                    <span id={statusId} className="discussion-status">
                      {status}
                    </span>
                  )}
                </span>
                {unread && <span className="unread-dot" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="icon-button discussion-actions-trigger"
                aria-label={`Discussion actions for ${item.title}`}
                title="Discussion actions"
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                {...menu.triggerHandlers(item)}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </nav>
      {discussions.every((item) => item.archived) && (
        <p className="sidebar-empty">
          {personal
            ? 'Your chats will appear here.'
            : 'Start a focused discussion about this project.'}
        </p>
      )}
      {archivedDiscussions.length > 0 && (
        <details className="archived-discussions">
          <summary>
            <ChevronRight size={13} className="archived-discussions-chevron" aria-hidden="true" />
            <span className="truncate">Archived</span>
            <span className="archived-discussions-count">{archivedDiscussions.length}</span>
          </summary>
          <nav
            className="discussion-list archived-discussion-list"
            aria-label="Archived discussions"
          >
            {archivedDiscussions.map((item) => {
              const isMenuOpen = menu.openMenu?.item.id === item.id
              return (
                <div
                  className="discussion-item"
                  data-menu-open={isMenuOpen || undefined}
                  key={item.id}
                >
                  <button
                    type="button"
                    className={`discussion-row archived ${discussionId === item.id && !settingsOpen ? 'active' : ''}`}
                    aria-current={discussionId === item.id && !settingsOpen ? 'page' : undefined}
                    aria-label={item.title}
                    onClick={() => selectDiscussion(item.id)}
                    onContextMenu={(event) => menu.openFromContextMenu(event, item)}
                    onKeyDown={(event) => {
                      if (isMenuOpen && event.key === 'ArrowDown') {
                        event.preventDefault()
                        menu.focusFirstMenuItem()
                      }
                    }}
                  >
                    <Archive size={13} aria-hidden="true" />
                    <span className="truncate">{item.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-button discussion-actions-trigger"
                    aria-label={`Discussion actions for ${item.title}`}
                    title="Discussion actions"
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    {...menu.triggerHandlers(item)}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                  </button>
                </div>
              )
            })}
          </nav>
        </details>
      )}
      {menu.renderMenu(
        (target) => `Discussion actions for ${target.title}`,
        (target) => {
          const busy = target.status !== DISCUSSION_STATUS.idle
          return (
            <>
              {!target.archived && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={disabled}
                    onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                    onClick={() => {
                      menu.closeMenu(false)
                      rename(target)
                    }}
                  >
                    Rename discussion
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={disabled || busy}
                    title={busy ? 'Stop active work before archiving.' : undefined}
                    onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                    onClick={() => {
                      menu.closeMenu(false)
                      archive(target)
                    }}
                  >
                    Archive discussion
                  </button>
                  <div className="context-menu-separator" role="separator" />
                </>
              )}
              <button
                type="button"
                role="menuitem"
                className="danger"
                disabled={disabled || busy}
                title={busy ? 'Stop active work before deleting.' : undefined}
                onPointerMove={(event) => focusWithoutRing(event.currentTarget)}
                onClick={() => {
                  menu.closeMenu(false)
                  deleteDiscussion(target)
                }}
              >
                Delete discussion
              </button>
            </>
          )
        },
      )}
    </>
  )
}
