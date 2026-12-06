import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  LoaderCircle,
  ShieldCheck,
  ShieldX,
} from 'lucide-react'
import type { Activity } from '../../shared/contracts'
import { ACTIVITY_KIND, ACTIVITY_STATUS } from '../../shared/runtime-values'
import { TimelineTime, useTimelineTimestamp } from './TimelineTime'

interface Props {
  activity: Activity
  memberName: string
  onExpand?(): void
}

const statusIcons = {
  running: LoaderCircle,
  complete: Check,
  failed: CircleAlert,
  denied: CircleSlash,
}

const toolStatusDescriptions = {
  running: 'Tool running',
  complete: 'Tool completed',
  failed: 'Tool failed',
  denied: 'Tool denied',
}

export function ActivityItem({ activity, memberName, onExpand }: Props) {
  const approval = activity.kind === ACTIVITY_KIND.approval
  const tool = activity.kind === ACTIVITY_KIND.tool
  const running = activity.status === ACTIVITY_STATUS.running
  const { ref, visible: showTime, onContextMenu } = useTimelineTimestamp<HTMLDetailsElement>()
  const Icon = approval
    ? activity.status === ACTIVITY_STATUS.complete
      ? ShieldCheck
      : ShieldX
    : statusIcons[activity.status]
  return (
    <details
      ref={ref}
      className={`activity-entry ${activity.status}${approval ? ' approval-record' : ''}`}
      data-timeline-id={activity.id}
      onContextMenu={onContextMenu}
      onToggle={(event) => {
        if (event.currentTarget.open) onExpand?.()
      }}
    >
      <summary aria-description={tool ? toolStatusDescriptions[activity.status] : undefined}>
        <Icon className={running ? 'activity-spinner' : undefined} size={14} aria-hidden="true" />
        <span className="activity-entry-label">
          {memberName} / {activity.label || 'Tool operation'}
        </span>
        {!approval && !tool && activity.status !== ACTIVITY_STATUS.complete && (
          <span className="activity-state">{activity.status}</span>
        )}
        <ChevronRight className="timeline-chevron" size={13} aria-hidden="true" />
        {showTime && <TimelineTime createdAt={activity.createdAt} />}
      </summary>
      {tool ? (
        <dl className="activity-tool-details">
          <dt>Arguments</dt>
          <dd>
            <pre>{activity.toolArguments ?? 'Not available.'}</pre>
          </dd>
          {!running && (
            <>
              <dt>Result</dt>
              <dd>
                <pre>{activity.toolResult || activity.detail || 'No text result.'}</pre>
              </dd>
            </>
          )}
        </dl>
      ) : (
        <pre>{activity.detail || 'No additional detail.'}</pre>
      )}
    </details>
  )
}
