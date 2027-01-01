import { z } from 'zod'
import {
  errorMessage,
  type Activity,
  type Discussion,
  type Message,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { INPUT_SOURCE, MESSAGE_KIND, MESSAGE_ROLE } from '../../shared/conversation-values'
import { agentMessages, conversationKey } from '../../shared/tabs'
import { isMessageVisible } from './message-visibility'
import { workspaceContexts } from '../../shared/personal'

export const READ_RECEIPTS_STORAGE_KEY = 'cohort:read-receipts:v1'
export const LATEST_SCROLL_THRESHOLD = 32

const receiptSchema = z.object({
  version: z.literal(1),
  conversations: z.record(z.string(), z.record(z.string(), z.string())),
})

export type ReadReceipts = z.infer<typeof receiptSchema>['conversations']
interface ReadFeed {
  key: string
  projectId: string
  discussionId: string
  entries: Record<string, string>
}

export interface UnreadFeed extends ReadFeed {
  memberId: string
}

const fingerprints = new WeakMap<object, { values: unknown[]; fingerprint: string }>()

// Keep the receipt algorithm unchanged; cache only while its exact inputs match.
function fingerprint(owner: Message | Activity, values: unknown[]): string {
  const cached = fingerprints.get(owner)
  if (
    cached &&
    cached.values.length === values.length &&
    values.every((value, index) => Object.is(value, cached.values[index]))
  )
    return cached.fingerprint
  const text = JSON.stringify(values)
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index)
    first = Math.imul(first ^ character, 0x01000193)
    second = Math.imul(second ^ character, 0x85ebca6b)
  }
  const result = `${text.length}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`
  fingerprints.set(owner, { values, fingerprint: result })
  return result
}

export function messageFingerprint(message: Message): string {
  return fingerprint(message, [
    message.createdAt,
    message.kind ?? MESSAGE_KIND.text,
    message.content,
    message.status,
  ])
}

export function activityFingerprint(activity: Activity): string {
  const setup = activity.pluginSetup?.result
  const issue = activity.mcpIssue
  return fingerprint(activity, [
    activity.createdAt,
    activity.label,
    activity.detail,
    activity.status,
    activity.runId,
    ...(setup ? [setup.checked, setup.enableRequested, setup.enabled] : []),
    ...(issue ? [issue.kind, issue.check?.ready, issue.check?.kind, issue.removed] : []),
    ...(activity.pluginChoices?.flatMap(({ id, at, action, outcome, issue }) => [
      id,
      at,
      action,
      outcome,
      issue,
    ]) ?? []),
  ])
}

export function unreadFeeds(
  snapshot: Pick<WorkspaceSnapshot, 'projects' | 'personal' | 'discussions' | 'activities'> | null,
): UnreadFeed[] {
  if (!snapshot) return []
  const feeds = new Map<string, UnreadFeed>()
  const contexts = workspaceContexts(snapshot)
  const discussions = new Map<string, Discussion[]>()
  for (const discussion of snapshot.discussions) {
    if (discussion.archived) continue
    const group = discussions.get(discussion.projectId)
    if (group) group.push(discussion)
    else discussions.set(discussion.projectId, [discussion])
  }
  for (const project of contexts) {
    for (const discussion of discussions.get(project.id) ?? []) {
      for (const member of project.team.members) {
        const key = conversationKey(project.id, discussion.id, member.id)
        const entries: Record<string, string> = {}
        for (const message of agentMessages(discussion, member.id)) {
          if (
            isMessageVisible(message) &&
            (message.role === MESSAGE_ROLE.assistant ||
              message.inputSource === INPUT_SOURCE.coordinator)
          )
            entries[`message:${message.id}`] = messageFingerprint(message)
        }
        feeds.set(key, {
          key,
          projectId: project.id,
          discussionId: discussion.id,
          memberId: member.id,
          entries,
        })
      }
    }
  }
  for (const activity of snapshot.activities) {
    const feed = feeds.get(
      conversationKey(activity.projectId, activity.discussionId, activity.memberId),
    )
    if (feed) feed.entries[`activity:${activity.id}`] = activityFingerprint(activity)
  }
  return [...feeds.values()]
}

function discussionKey(feed: ReadFeed): string {
  return JSON.stringify([feed.projectId, feed.discussionId])
}

export function discussionFeeds(feeds: UnreadFeed[]): ReadFeed[] {
  const discussions = new Map<string, ReadFeed>()
  for (const feed of feeds) {
    const key = discussionKey(feed)
    let discussion = discussions.get(key)
    if (!discussion) {
      discussion = {
        key,
        projectId: feed.projectId,
        discussionId: feed.discussionId,
        entries: {},
      }
      discussions.set(key, discussion)
    }
    Object.assign(discussion.entries, feed.entries)
  }
  return [...discussions.values()]
}

export function observeDiscussionFeeds(receipts: ReadReceipts, feeds: UnreadFeed[]): ReadReceipts {
  const missing = feeds.filter((feed) => !Object.hasOwn(receipts, discussionKey(feed)))
  if (!missing.length) return receipts
  const next = { ...receipts }
  for (const feed of missing) {
    const key = discussionKey(feed)
    next[key] = { ...next[key], ...receipts[feed.key] }
  }
  return next
}

export function observeUnreadFeeds(
  receipts: ReadReceipts,
  feeds: UnreadFeed[],
  baselineProjects: ReadonlySet<string>,
): ReadReceipts {
  const missing = feeds.filter((feed) => !Object.hasOwn(receipts, feed.key))
  if (!missing.length) return receipts
  const next = { ...receipts }
  for (const feed of missing)
    next[feed.key] = baselineProjects.has(feed.projectId) ? { ...feed.entries } : {}
  return next
}

export function acknowledgeFeed(receipts: ReadReceipts, feed: ReadFeed): ReadReceipts {
  const previous = receipts[feed.key]
  const entries = Object.entries(feed.entries)
  if (
    previous &&
    Object.keys(previous).length === entries.length &&
    entries.every(([id, version]) => previous[id] === version)
  )
    return receipts
  return { ...receipts, [feed.key]: { ...feed.entries } }
}

export function acknowledgeDisplayed(
  receipts: ReadReceipts,
  feed: ReadFeed,
  displayed: ReadonlySet<string>,
): ReadReceipts {
  const entries: Record<string, string> = {}
  for (const [id, version] of Object.entries(feed.entries)) {
    const value = displayed.has(id) ? version : receipts[feed.key]?.[id]
    if (value !== undefined) entries[id] = value
  }
  return acknowledgeFeed(receipts, { ...feed, entries })
}

export function acknowledgeVisibleFeed(
  receipts: ReadReceipts,
  visible: UnreadFeed,
  feeds: UnreadFeed[],
): ReadReceipts {
  let next = acknowledgeFeed(receipts, visible)
  for (const feed of feeds) {
    if (
      feed.key === visible.key ||
      feed.projectId !== visible.projectId ||
      feed.discussionId !== visible.discussionId
    )
      continue
    const previous = next[feed.key] ?? {}
    let entries = previous
    for (const [id, version] of Object.entries(feed.entries)) {
      if (visible.entries[id] !== version || previous[id] === version) continue
      if (entries === previous) entries = { ...previous }
      entries[id] = version
    }
    if (entries !== previous) next = { ...next, [feed.key]: entries }
  }
  return next
}

export function unreadCounts(receipts: ReadReceipts, feeds: ReadFeed[]): Record<string, number> {
  return Object.fromEntries(
    feeds.map((feed) => [
      feed.key,
      Object.entries(feed.entries).filter(([id, version]) => receipts[feed.key]?.[id] !== version)
        .length,
    ]),
  )
}

export function isConversationAtLatest(element: {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}): boolean {
  return (
    element.clientHeight > 0 &&
    element.scrollHeight - element.scrollTop - element.clientHeight <= LATEST_SCROLL_THRESHOLD
  )
}

export function loadReadReceipts(storage?: Pick<Storage, 'getItem'>): {
  state: ReadReceipts
  error: string | null
} {
  try {
    const raw = (storage ?? localStorage).getItem(READ_RECEIPTS_STORAGE_KEY)
    return { state: raw ? receiptSchema.parse(JSON.parse(raw)).conversations : {}, error: null }
  } catch (failure) {
    return {
      state: {},
      error: `Unread status could not be restored: ${errorMessage(failure)}. Histories are retained; read markers start fresh.`,
    }
  }
}

export function saveReadReceipts(
  conversations: ReadReceipts,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(READ_RECEIPTS_STORAGE_KEY, JSON.stringify({ version: 1, conversations }))
}
