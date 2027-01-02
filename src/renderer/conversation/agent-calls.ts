import type { Activity, Execution } from '../../shared/contracts'
import { HOST_TOOL } from '../../shared/host-tool-names'
import { parseToolPreview } from './tool-activity'

export function callExecution(
  activity: Activity,
  memberId: string,
  executions: readonly Execution[],
) {
  const call = parseAgentCallActivity(activity)
  if (!call || !activity.runId || !call.memberIds.includes(memberId)) return undefined
  const candidates = executions.filter(
    (e) =>
      e.projectId === activity.projectId &&
      e.discussionId === activity.discussionId &&
      e.memberId === memberId &&
      e.parentRunId === activity.runId &&
      e.phase === (call.kind === 'meeting' ? 'meeting' : 'delegation'),
  )
  const result = parseToolPreview(activity.toolResult)
  const results = Array.isArray(result?.conclusions) ? result.conclusions : [result]
  for (const item of results) {
    if (!item || item.memberId !== memberId || !Array.isArray(item.evidenceIds)) continue
    const evidence = new Set(item.evidenceIds)
    const match = candidates.find(
      (e) =>
        (e.inputMessageId && evidence.has(e.inputMessageId)) ||
        e.messageIds.some((id) => evidence.has(id)),
    )
    if (match) return match
  }
  const within = candidates.filter(
    (e) =>
      e.startedAt >= activity.createdAt &&
      (activity.completedAt === undefined || e.startedAt <= activity.completedAt),
  )
  return within.length === 1 ? within[0] : undefined
}

export interface ParsedAgentCall {
  kind: 'call' | 'meeting'
  memberIds: string[]
  preview: string
  readOnly?: boolean
}

const CALL_AGENT_LABELS = new Set<string>([HOST_TOOL.callAgent, `app/${HOST_TOOL.callAgent}`])
const TEAM_MEETING_LABELS = new Set<string>([HOST_TOOL.teamMeeting, `app/${HOST_TOOL.teamMeeting}`])

function collapsePreview(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length > 140 ? `${normalized.slice(0, 139).trimEnd()}\u2026` : normalized
}

function fallbackStringField(raw: string, field: string): string | undefined {
  const match = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
  if (!match?.[1]) return undefined
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]
  }
}

function fallbackMemberIds(raw: string): string[] {
  const match = raw.match(/"memberIds"\s*:\s*\[([^\]]*)\]/)
  if (!match?.[1]) return []
  return [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]!).filter(Boolean)
}

export function parseAgentCallActivity(activity: Activity): ParsedAgentCall | null {
  const label = activity.label.trim()
  if (CALL_AGENT_LABELS.has(label)) {
    const parsed = parseToolPreview(activity.toolArguments)
    const memberId =
      typeof parsed?.memberId === 'string'
        ? parsed.memberId
        : activity.toolArguments
          ? fallbackStringField(activity.toolArguments, 'memberId')
          : undefined
    const instruction =
      typeof parsed?.instruction === 'string'
        ? parsed.instruction
        : activity.toolArguments
          ? (fallbackStringField(activity.toolArguments, 'instruction') ?? '')
          : ''
    const readOnly =
      typeof parsed?.readOnly === 'boolean'
        ? parsed.readOnly
        : activity.toolArguments
          ? /"readOnly"\s*:\s*true/.test(activity.toolArguments)
          : undefined
    return {
      kind: 'call',
      memberIds: memberId ? [memberId] : [],
      preview: collapsePreview(instruction),
      readOnly,
    }
  }
  if (TEAM_MEETING_LABELS.has(label)) {
    const parsed = parseToolPreview(activity.toolArguments)
    const memberIds = Array.isArray(parsed?.memberIds)
      ? parsed.memberIds.filter(
          (item): item is string => typeof item === 'string' && item.length > 0,
        )
      : activity.toolArguments
        ? fallbackMemberIds(activity.toolArguments)
        : []
    const agenda =
      typeof parsed?.agenda === 'string'
        ? parsed.agenda
        : activity.toolArguments
          ? (fallbackStringField(activity.toolArguments, 'agenda') ?? '')
          : ''
    return {
      kind: 'meeting',
      memberIds: [...new Set(memberIds)],
      preview: collapsePreview(agenda),
    }
  }
  return null
}

export function isAgentCallActivity(activity: Activity): boolean {
  return isPeerRequest(activity) || parseAgentCallActivity(activity) !== null
}

export function isPeerRequest(activity: Activity): boolean {
  return activity.label === HOST_TOOL.askPeer || activity.label === `app/${HOST_TOOL.askPeer}`
}
