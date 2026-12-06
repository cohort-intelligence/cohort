import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Activity } from '../../shared/contracts'
import { ActivityItem } from './ActivityItem'
import { activitySummary } from './activity-groups'
import './activity.css'

interface Props {
  activities: Activity[]
  memberName(id: string): string
}

export function ActivityGroup({ activities, memberName }: Props) {
  const summary = activitySummary(activities)
  const [expanded, setExpanded] = useState<boolean>()
  const open = expanded ?? summary.running
  const keepExpanded = () => setExpanded(true)
  return (
    <details
      className="activity-group"
      aria-label="Tool activity"
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open !== open) setExpanded(event.currentTarget.open)
      }}
    >
      <summary>
        <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
        <span>{summary.label}</span>
      </summary>
      <div className="activity-rows">
        {activities.map((activity) => (
          <ActivityItem
            key={activity.id}
            activity={activity}
            memberName={memberName(activity.memberId)}
            onExpand={keepExpanded}
          />
        ))}
      </div>
    </details>
  )
}
