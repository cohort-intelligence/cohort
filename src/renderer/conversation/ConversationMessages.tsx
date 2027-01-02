import type { ReactNode, RefObject } from 'react'
import { ArrowRight, Users } from 'lucide-react'
import type { Activity, Discussion, Message, Project, TeamMember } from '../../shared/contracts'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import { DISCUSSION_TITLE_SOURCE } from '../../shared/conversation-values'
import { ErrorNotice } from '../components/ErrorNotice'
import { renderConversationTimeline } from './ConversationTimeline'
import { isPersonal } from '../../shared/personal'
import { TEAM_SETUP_PROMPT } from '../workspace/project-startup'

interface Props {
  project: Project
  discussion: Discussion
  member: TeamMember | undefined
  messages: Message[]
  pendingMessage?: Message
  activities: Activity[]
  toolCatalog?: readonly ToolCatalogEntry[]
  emptyDetail?: boolean
  unreadCall?(activity: Activity, id: string): boolean
  messageArea: RefObject<HTMLDivElement | null>
  rememberScroll(position: number): void
  openExternal(href: string): void
  openAgent(memberId: string, call?: Activity): void
  profile?(id: string): void
  reply?(id: string, message?: Message): void
  saveTemplate?(member: TeamMember): void
  configureAgent?(memberId: string, source?: HTMLElement): void
  changeDraft?(content: string): void
  runtimeActivity?: ReactNode
  pluginCard?(activity: Activity): ReactNode
  usage?: ReactNode
}

export function renderConversationMessages({
  project,
  discussion,
  member,
  messages,
  pendingMessage,
  activities,
  toolCatalog,
  messageArea,
  emptyDetail,
  unreadCall,
  rememberScroll,
  openExternal,
  openAgent,
  profile,
  reply,
  saveTemplate,
  configureAgent,
  changeDraft,
  runtimeActivity,
  pluginCard,
  usage,
}: Props) {
  const personal = isPersonal(project)
  const members = project.team.members
  const showTeamSetup =
    !personal &&
    members.length <= 1 &&
    Boolean(changeDraft) &&
    (!member || member.id === project.team.coordinatorId)
  const heading =
    !personal && discussion.titleSource === DISCUSSION_TITLE_SOURCE.pending
      ? 'What are we working on?'
      : discussion.title

  return (
    <div
      className="conversation-scroll"
      ref={messageArea}
      onScroll={(event) => rememberScroll(event.currentTarget.scrollTop)}
    >
      <div className="conversation">
        {emptyDetail ? (
          <p className="muted" role="status">
            No output linked to this call. Open all member history for more context.
          </p>
        ) : (
          messages.length === 0 &&
          !pendingMessage &&
          activities.length === 0 && (
            <section className="conversation-empty">
              <h1>{heading}</h1>
              {personal && <p>There are no messages in this chat.</p>}
              {showTeamSetup && changeDraft && (
                <button
                  type="button"
                  className="conversation-team-pill"
                  aria-label="Set up Agent Team for workspace: fill message draft"
                  onClick={() => changeDraft(TEAM_SETUP_PROMPT)}
                >
                  <Users size={13} aria-hidden="true" />
                  <span>Set up Agent Team for workspace</span>
                  <ArrowRight
                    size={12}
                    className="conversation-team-pill-arrow"
                    aria-hidden="true"
                  />
                </button>
              )}
              {!personal && members.length > 1 && (
                <p className="conversation-team-ready">
                  {members.map((item) => item.name).join(' · ')}
                </p>
              )}
            </section>
          )
        )}
        {renderConversationTimeline({
          project,
          discussionId: discussion.id,
          unreadCall,
          member,
          messages,
          pendingMessage,
          activities,
          toolCatalog,
          openExternal,
          openAgent,
          profile,
          reply,
          saveTemplate,
          configureAgent,
          pluginCard,
        })}
        {discussion.error && <ErrorNotice label="Discussion error: " message={discussion.error} />}
        {usage}
        {runtimeActivity}
      </div>
    </div>
  )
}
