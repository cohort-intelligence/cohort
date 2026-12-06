import type { Activity } from '../../shared/contracts'
import type { ConversationEntry } from '../../shared/conversation-timeline'
import { ACTIVITY_KIND, ACTIVITY_STATUS } from '../../shared/runtime-values'
import { isAgentCallActivity } from './agent-calls'

type ActivitySection = ConversationEntry | { kind: 'activities'; items: Activity[] }

export function activitySections(entries: ConversationEntry[]): ActivitySection[] {
  const sections: ActivitySection[] = []
  for (const entry of entries) {
    if (
      entry.kind !== 'activity' ||
      entry.item.kind === ACTIVITY_KIND.approval ||
      entry.item.agentCreation ||
      entry.item.agentUpdate ||
      entry.item.pluginSetup ||
      entry.item.mcpIssue ||
      isAgentCallActivity(entry.item)
    ) {
      sections.push(entry)
      continue
    }
    const previous = sections.at(-1)
    if (previous?.kind === 'activities') previous.items.push(entry.item)
    else sections.push({ kind: 'activities', items: [entry.item] })
  }
  return sections
}

export function activitySummary(activities: Activity[]) {
  const running = activities.some((activity) => activity.status === ACTIVITY_STATUS.running)
  const failed = activities.some((activity) => activity.status === ACTIVITY_STATUS.failed)
  const denied = activities.some((activity) => activity.status === ACTIVITY_STATUS.denied)
  const steps = `${activities.length} ${activities.length === 1 ? 'step' : 'steps'}`
  const label = running
    ? `Working on ${steps}`
    : failed
      ? `${steps} / includes failures`
      : denied
        ? `${steps} / includes denied operations`
        : `Completed ${steps}`
  return {
    running,
    label,
  }
}
