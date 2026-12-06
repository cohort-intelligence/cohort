import { createHash, randomUUID } from 'node:crypto'
import { type AgentRun, type Execution, type Message } from '../../shared/contracts'
import { sameProvider, type ModelProvider } from '../../shared/model-provider'
import { EXECUTION_STATUS } from '../../shared/execution-values'

import { MESSAGE_KIND, MESSAGE_STATUS } from '../../shared/conversation-values'

const MESSAGE_CONTEXT_PREFIX = 'context:'

export function message(
  memberId: string | null,
  role: Message['role'],
  content: string,
  recipientId?: string,
  inputSource?: Message['inputSource'],
): Message {
  return {
    id: randomUUID(),
    memberId,
    role,
    content,
    recipientId: recipientId ?? memberId ?? undefined,
    inputSource,
    createdAt: Date.now(),
    status: MESSAGE_STATUS.complete,
  }
}

export function conversationKey(
  projectId: string,
  discussionId: string,
  memberId: string,
  purpose: AgentRun['phase'],
  unique?: string,
  workspaceContextId?: string,
): string {
  return JSON.stringify([
    projectId,
    discussionId,
    memberId,
    purpose,
    unique ?? null,
    ...(workspaceContextId ? [workspaceContextId] : []),
  ])
}

export function identityHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

export function checkDiscussionProvider(
  executions: readonly Execution[],
  discussionId: string,
  memberId: string,
  provider: ModelProvider,
): boolean {
  const previous = executions.find(
    (execution) =>
      execution.discussionId === discussionId &&
      execution.memberId === memberId &&
      execution.provider,
  )?.provider
  const changed = previous && !sameProvider(previous, provider)
  const unboundHistory =
    !previous &&
    provider.type === 'profile' &&
    executions.some(
      (execution) =>
        execution.discussionId === discussionId &&
        execution.memberId === memberId &&
        (execution.status === EXECUTION_STATUS.complete || execution.messageIds.length),
    )
  if (changed || unboundHistory)
    throw new Error(
      "This Agent's previous turns are not bound to the selected Provider connection. Start a new discussion or restore the original connection.",
    )
  return Boolean(previous)
}

export function messagePrefix(key: string): string {
  return `${MESSAGE_CONTEXT_PREFIX}${identityHash(key)}`
}

export function memberHistory(messages: Message[], memberId: string, key: string): Message[] {
  const prefix = `${messagePrefix(key)}:`
  const filtered = messages.filter(
    (item) =>
      item.kind !== MESSAGE_KIND.reasoning &&
      !item.queued &&
      item.id.startsWith(prefix) &&
      (item.memberId === memberId || item.recipientId === memberId) &&
      (item.kind !== MESSAGE_KIND.compaction ||
        (item.status === MESSAGE_STATUS.complete && item.content.trim().length > 0)),
  )
  let lastCompaction = -1
  for (let index = filtered.length - 1; index >= 0; index--) {
    if (filtered[index]?.kind === MESSAGE_KIND.compaction) {
      lastCompaction = index
      break
    }
  }
  return structuredClone(lastCompaction >= 0 ? filtered.slice(lastCompaction) : filtered)
}
