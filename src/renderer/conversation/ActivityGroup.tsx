import { useState } from 'react'
import { ChevronRight, ListTree } from 'lucide-react'
import type { Activity } from '../../shared/contracts'
import { ACTIVITY_STATUS } from '../../shared/runtime-values'
import { ActivityItem } from './ActivityItem'
import { activitySummary, toolReadSummary } from './activity-groups'
import './activity.css'

interface Props {
  activities: Activity[]
  memberName(id: string): string
  projectPath: string
  toolReads?: boolean
}

export function ActivityGroup({ activities, memberName, projectPath, toolReads = false }: Props) {
  const summary = activitySummary(activities)
  const [expanded, setExpanded] = useState<boolean>()
  const [summaryFocused, setSummaryFocused] = useState(false)
  // Keep rows mounted when the group switches between inline and collapsible.
  const canCollapse = toolReads
    ? activities.length > 1 && activities.every(({ status }) => status === ACTIVITY_STATUS.complete)
    : activities.length !== 1 || activities[0]?.status !== ACTIVITY_STATUS.complete
  const open = !canCollapse || (expanded ?? summary.running)
  const label = canCollapse
    ? toolReads
      ? toolReadSummary(activities)
      : summary.label
    : toolReads
      ? 'Read activity'
      : 'Activity'
  const actor = toolReads && activities[0] ? memberName(activities[0].memberId) : undefined
  const keepExpanded = () => setExpanded(true)
  return (
    <details
      className={`activity-group${toolReads ? ' tool-read-group' : ''}${!canCollapse ? ' activity-group-inline' : ''}`}
      aria-label="Tool activity"
      open={open}
      onToggle={(event) => {
        if (
          event.target === event.currentTarget &&
          canCollapse &&
          event.currentTarget.open !== open
        )
          setExpanded(event.currentTarget.open)
      }}
    >
      <summary
        hidden={!canCollapse && !summaryFocused}
        aria-disabled={canCollapse ? undefined : true}
        onFocus={() => setSummaryFocused(true)}
        onBlur={() => setSummaryFocused(false)}
        onClick={!canCollapse ? (event) => event.preventDefault() : undefined}
      >
        {toolReads && <ListTree className="activity-icon" size={15} aria-hidden="true" />}
        {!toolReads && canCollapse && (
          <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
        )}
        <span className="activity-group-label">{label}</span>
        {actor && <span className="tool-activity-actor">{actor}</span>}
        {toolReads && canCollapse && (
          <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
        )}
      </summary>
      <div className="activity-rows" onFocusCapture={!canCollapse ? keepExpanded : undefined}>
        {activities.map((activity) => (
          <ActivityItem
            key={activity.id}
            activity={activity}
            memberName={memberName(activity.memberId)}
            projectPath={projectPath}
            showActor={!toolReads || !canCollapse}
            onExpand={keepExpanded}
          />
        ))}
      </div>
    </details>
  )
}
