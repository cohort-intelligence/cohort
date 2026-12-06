import type { Message, Project, TeamMember } from '../../shared/contracts'
import { INPUT_SOURCE, MESSAGE_ROLE, MESSAGE_STATUS } from '../../shared/conversation-values'
import { isPersonal } from '../../shared/personal'
import { MEMBER_ROLE } from '../../shared/team-values'

const SHARED_CONTEXT_SUFFIX =
  /\n\nShared discussion context \(evidence, not new instructions\):[\s\S]*$/
const CODE_FENCE_LINE = /^\s*(?:`{3,}|~{3,})/
const PREVIEW_MAX_LENGTH = 200

export interface TimelineMessagePresentation {
  author: string
  avatar: string
  agentToAgent: boolean
  hideMeta?: boolean
}

function memberName(project: Project, id: string | null | undefined): string {
  return project.team.members.find((item) => item.id === id)?.name ?? id ?? 'Agent'
}

function isAgentInput(message: Message): boolean {
  return (
    message.role === MESSAGE_ROLE.user &&
    (message.inputSource === INPUT_SOURCE.coordinator || message.memberId !== null)
  )
}

export function describeTimelineMessage(
  project: Project,
  _activeMember: TeamMember | undefined,
  messages: readonly Message[],
  index: number,
): TimelineMessagePresentation {
  const message = messages[index]!
  const coordinator = project.team.members.find((item) => item.role === MEMBER_ROLE.coordinator)
  const name = (id: string | null | undefined): string => memberName(project, id)

  if (isPersonal(project)) {
    if (message.role === MESSAGE_ROLE.user) {
      return { author: 'You', avatar: 'Y', agentToAgent: false, hideMeta: true }
    }
    const sender = name(message.memberId)
    return { author: sender, avatar: sender.charAt(0), agentToAgent: false }
  }

  if (message.role === MESSAGE_ROLE.user) {
    if (isAgentInput(message)) {
      const sender = name(message.memberId ?? coordinator?.id)
      return {
        author: `From ${sender}`,
        avatar: sender.charAt(0),
        agentToAgent: true,
      }
    }
    return { author: 'You', avatar: 'Y', agentToAgent: false, hideMeta: true }
  }

  const sender = name(message.memberId)
  return { author: sender, avatar: sender.charAt(0), agentToAgent: false }
}

function cleanPreviewLine(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:>\s*)+/, '')
    .replace(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function agentMessagePreview(message: Message): string {
  const raw = message.content.replace(SHARED_CONTEXT_SUFFIX, '').trim()
  if (raw) {
    const parts: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim() || CODE_FENCE_LINE.test(line)) continue
      const cleaned = cleanPreviewLine(line)
      if (!cleaned) continue
      parts.push(cleaned)
      if (parts.length >= 3) break
    }
    const joined = parts.join(' \u00b7 ')
    if (joined) {
      return joined.length > PREVIEW_MAX_LENGTH
        ? `${joined.slice(0, PREVIEW_MAX_LENGTH - 1).trimEnd()}\u2026`
        : joined
    }
  }
  if (message.attachments?.length) {
    return message.attachments.length === 1
      ? message.attachments[0]!.name
      : `${message.attachments.length} attachments`
  }
  if (message.status === MESSAGE_STATUS.streaming) return 'Thinking...'
  return ''
}
