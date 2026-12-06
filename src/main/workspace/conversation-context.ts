import type { Attachment } from '../../shared/attachments'
import type { Discussion, SharedKnowledge } from '../../shared/contracts'
import { MESSAGE_KIND, MESSAGE_STATUS } from '../../shared/conversation-values'
import { readProjectFile } from '../projects/project-files'
import { toolSessionId } from '../storage/paths'
import type { AttachmentStore } from './attachment-store'

const MAX_CONTEXT_CHARACTERS = 96_000
type ConversationScope = Pick<Discussion, 'projectId' | 'id'>

function boundedContext(context: string): string {
  if (context.length > MAX_CONTEXT_CHARACTERS)
    throw new Error('Selected context files exceed the 96,000-character demo limit.')
  return context
}

export async function readImportedContext(
  store: AttachmentStore,
  discussion: ConversationScope,
  attachments: Attachment[],
): Promise<string> {
  const sessionId = toolSessionId(discussion.projectId, discussion.id)
  const imported = await Promise.all(
    attachments
      .filter((attachment) => attachment.kind === 'file')
      .map(({ id }) => store.read(sessionId, id)),
  )
  return boundedContext(
    imported
      .map(({ attachment, content }) => `External reference file: ${attachment.name}\n${content}`)
      .join('\n\n'),
  )
}

export async function readConversationContext(
  store: AttachmentStore,
  discussion: Discussion,
  directory: string,
): Promise<string> {
  const files = await Promise.all(
    discussion.contextFiles.map((path) => readProjectFile(directory, path)),
  )
  const imported = await readImportedContext(store, discussion, discussion.contextAttachments ?? [])
  return boundedContext(
    [
      ...files.map((file) => `Context file: ${file.path}\n${file.content}`),
      ...(imported ? [imported] : []),
    ].join('\n\n'),
  )
}

export function discussionContext(discussion: Discussion): string {
  return discussion.messages
    .filter(
      (item) =>
        item.kind !== MESSAGE_KIND.reasoning &&
        !item.queued &&
        item.status === MESSAGE_STATUS.complete,
    )
    .slice(-30)
    .map((item) => `[${item.memberId ?? 'user'} -> ${item.recipientId ?? 'team'}]: ${item.content}`)
    .join('\n')
    .slice(-32_000)
}

export function discussionKnowledge(
  knowledge: SharedKnowledge[],
  discussion: ConversationScope,
): SharedKnowledge[] {
  const superseded = new Set(
    knowledge
      .filter((item) => item.projectId === discussion.projectId)
      .map((item) => item.supersedes)
      .filter((id): id is string => id !== null),
  )
  return knowledge.filter(
    (item) =>
      item.projectId === discussion.projectId &&
      (item.discussionId === null || item.discussionId === discussion.id) &&
      !superseded.has(item.id),
  )
}
