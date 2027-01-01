import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { formatDuration } from '../../shared/usage'
import type { Activity, Message, Project, TeamMember } from '../../shared/contracts'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import {
  conversationTimeline,
  INPUT_MESSAGE_ID_SEPARATOR,
  userInputId,
} from '../../shared/conversation-timeline'
import { MESSAGE_KIND, MESSAGE_ROLE } from '../../shared/conversation-values'
import { ActivityGroup } from './ActivityGroup'
import { ActivityItem } from './ActivityItem'
import { AgentCallCard } from './AgentCallCard'
import { AgentCreatedCard } from './AgentCreatedCard'
import { isPeerRequest, parseAgentCallActivity } from './agent-calls'
import { parseToolPreview } from './tool-activity'
import { activitySections, conversationSections, type ActivitySection } from './activity-groups'
import { agentMessagePreview, describeTimelineMessage } from './agent-messages'
import { isMessageVisible } from './message-visibility'
import { MessageItem } from './MessageItem'

interface Props {
  project: Project
  discussionId: string
  member?: TeamMember
  messages: Message[]
  pendingMessage?: Message
  activities: Activity[]
  toolCatalog?: readonly ToolCatalogEntry[]
  openExternal(href: string): void
  unreadCall?(activity: Activity, id: string): boolean
  openAgent?(memberId: string, call?: Activity): void
  profile?(id: string): void
  reply?(id: string, message?: Message): void
  saveTemplate?(member: TeamMember): void
  configureAgent?(memberId: string, source?: HTMLElement): void
  pluginCard?(activity: Activity): ReactNode
}

export function renderConversationTimeline({
  project,
  discussionId,
  member,
  messages,
  pendingMessage,
  activities,
  toolCatalog,
  openExternal,
  openAgent,
  unreadCall,
  profile,
  reply,
  saveTemplate,
  configureAgent,
  pluginCard,
}: Props) {
  const name = (id: string | null | undefined): string =>
    project.team.members.find((item) => item.id === id)?.name ?? id ?? 'Agent'
  const visibleMessages = messages.filter(isMessageVisible)
  if (pendingMessage) visibleMessages.push(pendingMessage)
  const indices = new Map(visibleMessages.map((item, index) => [item.id, index]))
  const entries = conversationTimeline(visibleMessages, activities)
  const providers = new Map(toolCatalog?.map(({ id, provider }) => [id, provider]))
  let previousMessage: Message | undefined
  const renderEntry = (entry: ActivitySection) => {
    if ('items' in entry) {
      return (
        <ActivityGroup
          key={entry.items[0]?.id}
          activities={entry.items}
          memberName={name}
          projectPath={project.path}
          toolReads={entry.kind === 'tool-reads'}
        />
      )
    }
    if (entry.kind === 'activity') {
      const { agentCreation, agentUpdate, templateMemberId } = entry.item
      if (templateMemberId) {
        const target = project.team.members.find(
          (item) => item.id === templateMemberId && item.id !== project.team.coordinatorId,
        )
        return (
          <section
            key={entry.item.id}
            className="conversation-agent-card"
            aria-label="Agent Library preview"
          >
            <div className="conversation-agent-heading">
              <strong>{target?.name ?? 'No longer on this Team'}</strong>
              {target && saveTemplate && (
                <button type="button" onClick={() => saveTemplate(target)}>
                  Review and save to Agent Library
                </button>
              )}
            </div>
          </section>
        )
      }
      if (agentCreation)
        return (
          <AgentCreatedCard
            key={entry.item.id}
            creation={agentCreation}
            member={project.team.members.find(({ id }) => id === agentCreation.memberId)}
            openAgent={reply ?? openAgent}
            configureAgent={configureAgent}
          />
        )
      if (agentUpdate)
        return (
          <AgentCreatedCard
            key={entry.item.id}
            kind="updated"
            creation={agentUpdate}
            member={project.team.members.find(({ id }) => id === agentUpdate.memberId)}
            openAgent={reply ?? openAgent}
            configureAgent={configureAgent}
          />
        )
      if (pluginCard && (entry.item.pluginSetup || entry.item.mcpIssue))
        return pluginCard(entry.item)
      if (isPeerRequest(entry.item)) {
        const activity = entry.item
        const args = parseToolPreview(activity.toolArguments)
        const result = parseToolPreview(activity.toolResult)
        const peer = project.team.members.find((m) => m.id === args?.memberId)
        const status =
          activity.status !== 'complete'
            ? activity.status
            : result?.status === 'busy'
              ? 'Busy · not queued'
              : result?.status === 'answered'
                ? 'Replied'
                : 'Complete'
        return (
          <details className="peer-request" key={activity.id} data-timeline-id={activity.id}>
            <summary>
              <strong>
                {name(activity.memberId)} → {peer?.name ?? 'Teammate'}
              </strong>
              <span>{status}</span>
              {typeof args?.question === 'string' && (
                <small className="truncate">{args.question}</small>
              )}
            </summary>
            {typeof args?.question === 'string' && <p>{args.question}</p>}
            {typeof result?.guidance === 'string' && <p>{result.guidance}</p>}
            <ActivityItem
              activity={activity}
              memberName={name(activity.memberId)}
              projectPath={project.path}
            />
          </details>
        )
      }
      const agentCall = parseAgentCallActivity(entry.item)
      if (agentCall)
        return (
          <AgentCallCard
            key={entry.item.id}
            activity={entry.item}
            call={agentCall}
            unreadCall={unreadCall}
            members={project.team.members}
            openAgent={openAgent ? (id) => openAgent(id, entry.item) : undefined}
          />
        )
      return (
        <ActivityItem
          key={entry.item.id}
          activity={entry.item}
          memberName={name(entry.item.memberId)}
          projectPath={project.path}
          toolProvider={providers.get(entry.item.label)}
        />
      )
    }
    const message = entry.item
    const sending = message === pendingMessage
    const inputId = sending ? message.id : userInputId(message)
    const index = indices.get(message.id) ?? 0
    const presentation = describeTimelineMessage(project, member, visibleMessages, index)
    const reasoning = message.kind === MESSAGE_KIND.reasoning
    const compaction = message.kind === MESSAGE_KIND.compaction
    const standaloneCard = reasoning || compaction
    const continuation =
      !standaloneCard &&
      !presentation.agentToAgent &&
      previousMessage?.role === message.role &&
      previousMessage.memberId === message.memberId &&
      (message.role === MESSAGE_ROLE.user
        ? previousMessage.recipientId === message.recipientId
        : message.memberId !== null)
    if (!standaloneCard) previousMessage = presentation.agentToAgent ? undefined : message
    return (
      <MessageItem
        key={inputId ? `${INPUT_MESSAGE_ID_SEPARATOR}${inputId}` : message.id}
        discussionId={discussionId}
        message={message}
        sending={sending}
        author={presentation.author}
        profile={project.team.members.some((m) => m.id === message.memberId) ? profile : undefined}
        reply={reply}
        recipient={
          message.role === 'user' &&
          !presentation.agentToAgent &&
          message.recipientId &&
          message.recipientId !== project.team.coordinatorId
            ? name(message.recipientId)
            : undefined
        }
        avatar={presentation.avatar}
        hideMeta={presentation.hideMeta}
        continuation={continuation}
        agentToAgent={presentation.agentToAgent}
        preview={presentation.agentToAgent ? agentMessagePreview(message) : undefined}
        openExternal={openExternal}
      />
    )
  }
  return conversationSections(entries).map((section) => {
    if (section.kind !== 'work') return renderEntry(section)
    const { entries: work, elapsed, reasoning } = section
    return (
      <WorkGroup
        key={work[0]!.item.id}
        elapsed={elapsed}
        reasoning={reasoning}
        tools={work.length - reasoning}
      >
        {activitySections(work).map(renderEntry)}
      </WorkGroup>
    )
  })
}

function WorkGroup({
  elapsed,
  reasoning,
  tools,
  children,
}: {
  elapsed?: number
  reasoning: number
  tools: number
  children: ReactNode
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  const fold = elapsed !== undefined
  useLayoutEffect(() => {
    const group = ref.current!
    if (fold && group.contains(group.ownerDocument.activeElement))
      group.querySelector('summary')?.focus({ preventScroll: true })
    group.open = !fold
  }, [fold])
  const label = [
    reasoning && `${reasoning} reasoning ${reasoning === 1 ? 'summary' : 'summaries'}`,
    tools && `${tools} tool ${tools === 1 ? 'call' : 'calls'}`,
    fold && formatDuration(elapsed),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <details
      ref={ref}
      className={`activity-group work-group${fold ? '' : ' activity-group-inline'}`}
    >
      <summary hidden={!fold}>
        <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
        {label}
      </summary>
      <div className="activity-rows">{children}</div>
    </details>
  )
}
