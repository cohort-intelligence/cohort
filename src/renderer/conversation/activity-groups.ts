import type { Activity } from '../../shared/contracts'
import type { ConversationEntry } from '../../shared/conversation-timeline'
import { MESSAGE_KIND, MESSAGE_ROLE, MESSAGE_STATUS } from '../../shared/conversation-values'
import { ACTIVITY_KIND, ACTIVITY_STATUS } from '../../shared/runtime-values'
import { isAgentCallActivity } from './agent-calls'
import { toolReadBatch } from './tool-activity'

export type ActivitySection =
  | ConversationEntry
  | { kind: 'activities' | 'tool-reads'; items: Activity[] }

interface WorkSection {
  kind: 'work'
  entries: ConversationEntry[]
  reasoning: number
  elapsed?: number
}

function isWork(entry: ConversationEntry): boolean {
  if (!entry.item.runId) return false
  if (entry.kind === 'message')
    return (
      entry.item.kind === MESSAGE_KIND.reasoning &&
      (entry.item.status === MESSAGE_STATUS.complete ||
        entry.item.status === MESSAGE_STATUS.streaming)
    )
  const item = entry.item
  return (
    item.kind === ACTIVITY_KIND.tool &&
    !item.templateMemberId &&
    !item.agentCreation &&
    !item.agentUpdate &&
    !item.pluginSetup &&
    !item.mcpIssue &&
    !isAgentCallActivity(item) &&
    (item.status === ACTIVITY_STATUS.complete || item.status === ACTIVITY_STATUS.running)
  )
}

export function conversationSections(
  entries: ConversationEntry[],
): (ActivitySection | WorkSection)[] {
  const sections: (ActivitySection | WorkSection)[] = []
  const pending = new Map<string, WorkSection[]>()
  let start = 0
  for (const [index, entry] of entries.entries()) {
    const { runId, memberId } = entry.item
    const key = JSON.stringify([runId, memberId])
    if (isWork(entry)) {
      if (start < index) sections.push(...activitySections(entries.slice(start, index)))
      start = index + 1
      const groups = pending.get(key) ?? []
      let group = groups.at(-1)
      if (!group || group !== sections.at(-1)) {
        group = { kind: 'work', entries: [], reasoning: 0 }
        groups.push(group)
        pending.set(key, groups)
        sections.push(group)
      }
      group.entries.push(entry)
      if (entry.kind === 'message') group.reasoning++
    } else if (entry.kind === 'message') {
      const message = entry.item
      if (message.role === MESSAGE_ROLE.user) pending.clear()
      else if ((!message.kind || message.kind === MESSAGE_KIND.text) && message.content.trim()) {
        for (const group of pending.get(key) ?? []) {
          if (group.entries.every(({ item }) => item.status === MESSAGE_STATUS.complete))
            group.elapsed = message.createdAt - group.entries[0]!.item.createdAt
        }
        pending.delete(key)
      }
    }
  }
  sections.push(...activitySections(entries.slice(start)))
  return sections
}

export function activitySections(entries: ConversationEntry[]): ActivitySection[] {
  const sections: ActivitySection[] = []
  for (const entry of entries) {
    if (
      entry.kind !== 'activity' ||
      entry.item.kind === ACTIVITY_KIND.approval ||
      entry.item.templateMemberId ||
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
    if (entry.item.kind === ACTIVITY_KIND.tool) {
      if (!toolReadBatch(entry.item.label)) {
        sections.push(entry)
      } else if (
        previous?.kind === 'tool-reads' &&
        entry.item.runId !== null &&
        previous.items[0]?.runId === entry.item.runId &&
        previous.items[0]?.memberId === entry.item.memberId
      ) {
        previous.items.push(entry.item)
      } else {
        sections.push({ kind: 'tool-reads', items: [entry.item] })
      }
    } else if (previous?.kind === 'activities') {
      previous.items.push(entry.item)
    } else {
      sections.push({ kind: 'activities', items: [entry.item] })
    }
  }
  return sections
}

export function toolReadSummary(activities: Activity[]): string {
  const counts = new Map<string, number>()
  for (const activity of activities) {
    const batch = toolReadBatch(activity.label)
    if (batch) counts.set(batch, (counts.get(batch) ?? 0) + 1)
  }
  return Array.from(counts, ([label, count]) =>
    count > 1 ? `${label} (${count} calls)` : label,
  ).join(' \u00b7 ')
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
