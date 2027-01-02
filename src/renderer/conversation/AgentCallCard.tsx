import { ArrowRight, Check, CircleAlert, CircleSlash, LoaderCircle, Users } from 'lucide-react'
import type { Activity, TeamMember } from '../../shared/contracts'
import { ACTIVITY_STATUS } from '../../shared/runtime-values'
import type { ParsedAgentCall } from './agent-calls'
import { TimelineTime, useTimelineTimestamp } from './TimelineTime'
import './agent-call-card.css'

interface Props {
  activity: Activity
  call: ParsedAgentCall
  members: readonly TeamMember[]
  openAgent?(memberId: string): void
  unreadCall?(activity: Activity, id: string): boolean
}

const statusIcons = {
  running: LoaderCircle,
  complete: Check,
  failed: CircleAlert,
  denied: CircleSlash,
}

export function AgentCallCard({ activity, call, members, openAgent, unreadCall }: Props) {
  const running = activity.status === ACTIVITY_STATUS.running
  const failed = activity.status === ACTIVITY_STATUS.failed
  const denied = activity.status === ACTIVITY_STATUS.denied
  const StatusIcon = statusIcons[activity.status]
  const { ref, visible: showTime, onContextMenu } = useTimelineTimestamp<HTMLDivElement>()
  const targets = call.memberIds.map((id) => ({
    id,
    member: members.find((item) => item.id === id),
  }))

  if (call.kind === 'call') {
    const target = targets[0]
    const targetName = target?.member?.name ?? target?.id ?? 'Agent'
    const actionLabel = running
      ? call.readOnly
        ? `Consulting ${targetName}…`
        : `Calling ${targetName}…`
      : failed
        ? `Call to ${targetName} failed`
        : denied
          ? `Call to ${targetName} denied`
          : call.readOnly
            ? `Consulted ${targetName}`
            : `Called ${targetName}`
    const canOpen = Boolean(target?.member && openAgent)
    const content = (
      <>
        <StatusIcon
          className={`agent-call-icon${running ? ' activity-spinner' : ''}`}
          size={14}
          aria-hidden="true"
        />
        <span className="agent-call-text">
          <span className="agent-call-title">{actionLabel}</span>
          {call.preview && <span className="agent-call-preview">{call.preview}</span>}
        </span>
        {showTime && <TimelineTime createdAt={activity.createdAt} />}
        {canOpen ? (
          <span className="agent-call-open" aria-hidden="true">
            {target && unreadCall?.(activity, target.id) ? 'Unread' : 'Open'}
            <ArrowRight size={13} />
          </span>
        ) : target && !target.member ? (
          <span className="agent-call-removed">Removed</span>
        ) : null}
      </>
    )

    return (
      <div
        ref={ref}
        className={`agent-call-card ${activity.status}`}
        data-timeline-id={activity.id}
        onContextMenu={onContextMenu}
      >
        {canOpen ? (
          <button
            type="button"
            className="agent-call-row"
            aria-label={`Open ${targetName} conversation`}
            onClick={() => openAgent!(target!.member!.id)}
          >
            {content}
          </button>
        ) : (
          <div className="agent-call-row static">{content}</div>
        )}
      </div>
    )
  }

  const meetingLabel = running
    ? 'Team meeting in progress…'
    : failed
      ? 'Team meeting failed'
      : denied
        ? 'Team meeting denied'
        : 'Team meeting'

  return (
    <div
      ref={ref}
      className={`agent-call-card meeting ${activity.status}`}
      data-timeline-id={activity.id}
      onContextMenu={onContextMenu}
    >
      <div className="agent-call-meeting-head">
        {running ? (
          <StatusIcon className="agent-call-icon activity-spinner" size={14} aria-hidden="true" />
        ) : (
          <Users className="agent-call-icon" size={14} aria-hidden="true" />
        )}
        <span className="agent-call-text">
          <span className="agent-call-title">{meetingLabel}</span>
          {call.preview && <span className="agent-call-preview">{call.preview}</span>}
        </span>
        {showTime && <TimelineTime createdAt={activity.createdAt} />}
      </div>
      {targets.length > 0 && (
        <div className="agent-call-targets">
          {targets.map(({ id, member }) =>
            member && openAgent ? (
              <button
                key={id}
                type="button"
                className="agent-call-chip"
                aria-label={`Open ${member.name} conversation`}
                onClick={() => openAgent(member.id)}
              >
                <span>
                  {member.name}
                  {unreadCall?.(activity, id) && ' · Unread'}
                </span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            ) : (
              <span key={id} className="agent-call-chip static">
                {member?.name ?? id}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  )
}
