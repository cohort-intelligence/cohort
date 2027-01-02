import { describe, expect, it, vi } from 'vitest'
import { memberFixture, projectFixture } from '../../support/renderer'
import type { Activity, Discussion, Message } from '../../../src/shared/contracts'
import { conversationKey } from '../../../src/shared/tabs'
import { personalProject } from '../../../src/shared/personal'
import {
  acknowledgeFeed,
  acknowledgeDisplayed,
  acknowledgeVisibleFeed,
  activityFingerprint,
  discussionFeeds,
  isConversationAtLatest,
  loadReadReceipts,
  messageFingerprint,
  observeDiscussionFeeds,
  observeUnreadFeeds,
  READ_RECEIPTS_STORAGE_KEY,
  saveReadReceipts,
  unreadCounts,
  unreadFeeds,
  type ReadReceipts,
  type UnreadFeed,
} from '../../../src/renderer/conversation/unread-updates'

const message: Message = {
  id: 'answer',
  role: 'assistant',
  memberId: 'coordinator',
  content: 'One',
  status: 'streaming',
  createdAt: 1,
}
const activity: Activity = {
  id: 'tool',
  projectId: 'project',
  discussionId: 'discussion',
  runId: null,
  memberId: 'coordinator',
  label: 'Read source',
  detail: 'Reading',
  status: 'running',
  createdAt: 2,
}
const feed: UnreadFeed = {
  key: conversationKey('project', 'discussion', 'coordinator'),
  projectId: 'project',
  discussionId: 'discussion',
  memberId: 'coordinator',
  entries: { 'message:answer': messageFingerprint(message) },
}

describe('conversation read receipts', () => {
  it('acknowledges only displayed entries and keeps prior receipts when switching scopes', () => {
    const combined = { ...feed, entries: { direct: 'v2', internal: 'new', old: 'saved' } }
    const main = acknowledgeDisplayed(
      { [feed.key]: { old: 'saved', internal: 'previous' } },
      combined,
      new Set(['direct']),
    )
    expect(unreadCounts(main, [combined])[feed.key]).toBe(1)
    const detail = acknowledgeDisplayed(main, combined, new Set(['internal']))
    expect(unreadCounts(detail, [combined])[feed.key]).toBe(0)
    expect(
      unreadCounts(acknowledgeDisplayed({}, combined, new Set(['internal'])), [combined])[feed.key],
    ).toBe(2)
  })
  it('notices a recheck or removal on an existing MCP issue card', () => {
    const issue: NonNullable<Activity['mcpIssue']> = {
      pluginId: 'tracker',
      binding: 'a'.repeat(64),
      kind: 'credentials-rejected',
    }
    const item: Activity = { ...activity, mcpIssue: issue }
    const rejected = activityFingerprint(item)
    issue.check = { ready: true }
    const checked = activityFingerprint(item)
    expect(checked).not.toBe(rejected)
    issue.removed = true
    const removed = activityFingerprint(item)
    expect(removed).not.toBe(checked)
    item.pluginChoices = [
      {
        id: 'ad7c4077-9434-47f0-bf58-31b1e6c6d21c',
        at: 1000,
        action: 'remove-service',
        outcome: 'removed',
      },
    ]
    expect(activityFingerprint(item)).not.toBe(removed)
  })

  it('reuses fingerprints until the exact content or status changes, including in-place updates', () => {
    const input = { ...message }
    const first = messageFingerprint(input)
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      expect(messageFingerprint(input)).toBe(first)
      expect(stringify).not.toHaveBeenCalled()
      input.content = 'Two'
      expect(messageFingerprint(input)).not.toBe(first)
      input.status = 'complete'
      messageFingerprint(input)
      expect(stringify).toHaveBeenCalledTimes(2)
    } finally {
      stringify.mockRestore()
    }
  })

  it('tracks personal conversation updates without treating Personal as a repository', () => {
    const personal = personalProject('private-runtime')
    const discussion: Discussion = {
      id: 'private-chat',
      projectId: personal.id,
      memberId: 'coordinator',
      title: 'Private chat',
      titleSource: 'user',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      contextFiles: [],
      messages: [message],
      status: 'idle',
      error: null,
    }
    const feeds = unreadFeeds({
      projects: [projectFixture()],
      personal,
      discussions: [discussion],
      activities: [{ ...activity, projectId: personal.id, discussionId: discussion.id }],
    })
    expect(feeds).toHaveLength(1)
    expect(feeds[0]!.projectId).toBe(personal.id)
    expect(
      unreadCounts({}, feeds)[conversationKey(personal.id, discussion.id, 'coordinator')],
    ).toBe(2)
  })
  it('baselines existing histories but preserves saved unread and notices new discussions', () => {
    const receipts = observeUnreadFeeds({}, [feed], new Set(['project']))
    expect(unreadCounts(receipts, [feed])[feed.key]).toBe(0)
    expect(observeUnreadFeeds(receipts, [feed], new Set())).toBe(receipts)
    const updated = {
      ...feed,
      entries: {
        ...feed.entries,
        'message:new': messageFingerprint({ ...message, content: 'Two' }),
      },
    }
    expect(
      unreadCounts(observeUnreadFeeds(receipts, [updated], new Set(['project'])), [updated])[
        feed.key
      ],
    ).toBe(1)
    const newTopic = {
      ...feed,
      key: conversationKey('project', 'new-topic', 'coordinator'),
      discussionId: 'new-topic',
    }
    expect(
      unreadCounts(observeUnreadFeeds(receipts, [newTopic], new Set()), [newTopic])[newTopic.key],
    ).toBe(1)
  })

  it('counts a streaming message or tool once regardless of subsequent updates', () => {
    const receipts = { [feed.key]: {} }
    for (const content of ['One', 'Two', 'A longer streamed output']) {
      const updated = {
        ...feed,
        entries: {
          'message:answer': messageFingerprint({ ...message, content }),
          'activity:tool': activityFingerprint({ ...activity, detail: content }),
        },
      }
      expect(unreadCounts(receipts, [updated])[feed.key]).toBe(2)
    }
  })

  it.each([undefined, 'text', 'reasoning'] as const)(
    'stops counting an empty %s response when it completes without changing stored messages',
    (kind) => {
      const project = projectFixture()
      const discussion: Discussion = {
        id: 'discussion',
        projectId: project.id,
        memberId: 'coordinator',
        title: 'Topic',
        titleSource: 'user',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        contextFiles: [],
        status: 'idle',
        error: null,
        messages: [{ ...message, kind, content: '' }],
      }
      const snapshot = { projects: [project], discussions: [discussion], activities: [activity] }
      const counts = () => unreadCounts({}, unreadFeeds(snapshot))[feed.key]
      expect(counts()).toBe(2)
      for (const content of ['', ' \n\t ']) {
        discussion.messages = [{ ...message, kind, content, status: 'complete' }]
        const before = structuredClone(discussion.messages)
        expect(counts()).toBe(1)
        expect(discussion.messages).toEqual(before)
      }
      for (const status of ['streaming', 'error', 'interrupted'] as const) {
        discussion.messages = [{ ...message, kind, content: '', status }]
        expect(counts()).toBe(2)
      }
      discussion.messages = [{ ...message, kind, content: 'Done', status: 'complete' }]
      expect(counts()).toBe(2)
    },
  )

  it('notices equal-length replacements and completion after a partial output was read', () => {
    const receipts = acknowledgeFeed({}, feed)
    const replaced = {
      ...feed,
      entries: { 'message:answer': messageFingerprint({ ...message, content: 'Two' }) },
    }
    expect(unreadCounts(receipts, [replaced])[feed.key]).toBe(1)
    const finished = {
      ...feed,
      entries: { 'message:answer': messageFingerprint({ ...message, status: 'complete' }) },
    }
    expect(unreadCounts(receipts, [finished])[feed.key]).toBe(1)
    expect(messageFingerprint({ ...message, kind: 'text' })).toBe(messageFingerprint(message))
    expect(activityFingerprint({ ...activity, status: 'complete' })).not.toBe(
      activityFingerprint(activity),
    )
  })

  it('acknowledges only the viewed conversation and drops deleted-entry receipts', () => {
    const other = {
      ...feed,
      key: conversationKey('other-project', 'discussion', 'coordinator'),
      projectId: 'other-project',
    }
    const receipts: ReadReceipts = { [feed.key]: { old: 'old' }, [other.key]: {} }
    const read = acknowledgeFeed(receipts, feed)
    expect(unreadCounts(read, [feed, other])).toEqual({ [feed.key]: 0, [other.key]: 1 })
    expect(read[feed.key]).toEqual(feed.entries)
    expect(acknowledgeFeed(read, feed)).toBe(read)
  })

  it('isolates member unread feeds across projects, discussions and agents', () => {
    const project = projectFixture()
    project.team.members = [memberFixture('coordinator'), memberFixture('reviewer')]
    const discussion: Discussion = {
      id: 'discussion',
      projectId: project.id,
      memberId: 'coordinator',
      title: 'Topic',
      titleSource: 'user',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      contextFiles: [],
      status: 'idle',
      error: null,
      messages: [
        message,
        { ...message, id: 'review', memberId: 'reviewer', kind: 'reasoning' },
        {
          ...message,
          id: 'own-input',
          role: 'user',
          memberId: null,
          recipientId: 'coordinator',
          inputSource: 'user',
        },
        {
          ...message,
          id: 'delegation',
          role: 'user',
          memberId: null,
          recipientId: 'reviewer',
          inputSource: 'coordinator',
        },
      ],
    }
    const feeds = unreadFeeds({
      projects: [project],
      discussions: [discussion, { ...discussion, id: 'archive', archived: true }],
      activities: [
        activity,
        { ...activity, id: 'other-project', projectId: 'other' },
        { ...activity, id: 'other-topic', discussionId: 'archive' },
        { ...activity, id: 'reviewer-tool', memberId: 'reviewer' },
      ],
    })
    expect(feeds).toHaveLength(2)
    expect(Object.keys(feeds[0]!.entries)).toEqual(['message:answer', 'activity:tool'])
    expect(Object.keys(feeds[1]!.entries)).toEqual([
      'message:review',
      'message:delegation',
      'activity:reviewer-tool',
    ])
    expect(unreadFeeds(null)).toEqual([])
  })

  it('requires visible geometry and a genuine near-bottom position', () => {
    expect(isConversationAtLatest({ scrollHeight: 1000, scrollTop: 0, clientHeight: 500 })).toBe(
      false,
    )
    expect(isConversationAtLatest({ scrollHeight: 1000, scrollTop: 400, clientHeight: 500 })).toBe(
      false,
    )
    expect(isConversationAtLatest({ scrollHeight: 1000, scrollTop: 480, clientHeight: 500 })).toBe(
      true,
    )
    expect(isConversationAtLatest({ scrollHeight: 100, scrollTop: 0, clientHeight: 500 })).toBe(
      true,
    )
    expect(isConversationAtLatest({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 })).toBe(false)
  })

  it('acknowledges actually viewed team entries across shared and focused views without crossing discussions or projects', () => {
    const reviewer: UnreadFeed = {
      ...feed,
      key: conversationKey('project', 'discussion', 'reviewer'),
      memberId: 'reviewer',
      entries: { 'message:review': 'review', 'activity:review-tool': 'tool' },
    }
    const shared = { ...feed, entries: { ...feed.entries, ...reviewer.entries } }
    const otherProject = {
      ...reviewer,
      projectId: 'other',
      key: conversationKey('other', 'discussion', 'reviewer'),
    }
    const otherDiscussion = {
      ...reviewer,
      discussionId: 'other',
      key: conversationKey('project', 'other', 'reviewer'),
    }
    const feeds = [shared, reviewer, otherProject, otherDiscussion]
    const focused = acknowledgeVisibleFeed({}, reviewer, feeds)
    expect(unreadCounts(focused, feeds)).toEqual({
      [shared.key]: 1,
      [reviewer.key]: 0,
      [otherProject.key]: 2,
      [otherDiscussion.key]: 2,
    })
    const all = acknowledgeVisibleFeed(focused, shared, feeds)
    expect(unreadCounts(all, feeds)).toEqual({
      [shared.key]: 0,
      [reviewer.key]: 0,
      [otherProject.key]: 2,
      [otherDiscussion.key]: 2,
    })
    expect(acknowledgeVisibleFeed(all, shared, feeds)).toBe(all)
  })

  it('does not acknowledge a newer shared entry that was not visible in the focused view', () => {
    const focused: UnreadFeed = {
      ...feed,
      key: conversationKey('project', 'discussion', 'reviewer'),
      memberId: 'reviewer',
      entries: { 'message:review': 'old' },
    }
    const shared = { ...feed, entries: { 'message:review': 'new' } }
    const feeds = [shared, focused]
    expect(unreadCounts(acknowledgeVisibleFeed({}, focused, feeds), feeds)).toEqual({
      [shared.key]: 1,
      [focused.key]: 0,
    })
  })
})

describe('discussion read markers', () => {
  const reviewer: UnreadFeed = {
    ...feed,
    key: conversationKey('project', 'discussion', 'reviewer'),
    memberId: 'reviewer',
    entries: { 'message:review': messageFingerprint({ ...message, content: 'Review' }) },
  }

  it('groups all Agents by project and discussion without changing their feeds', () => {
    const otherTopic = {
      ...feed,
      key: conversationKey('project', 'other-topic', 'coordinator'),
      discussionId: 'other-topic',
    }
    const otherProject = {
      ...feed,
      key: conversationKey('other-project', 'discussion', 'coordinator'),
      projectId: 'other-project',
    }
    const feeds = [feed, reviewer, otherTopic, otherProject]
    const before = structuredClone(feeds)
    const discussions = discussionFeeds(feeds)
    expect(discussions).toHaveLength(3)
    expect(discussions[0]!.entries).toEqual({ ...feed.entries, ...reviewer.entries })
    expect(new Set(discussions.map((item) => item.key)).size).toBe(3)
    expect(discussions.every((item) => !feeds.some((agent) => agent.key === item.key))).toBe(true)
    expect(feeds).toEqual(before)
  })

  it('preserves existing unread state when adding independent discussion receipts', () => {
    const feeds = [feed, reviewer]
    const discussions = discussionFeeds(feeds)
    const previous: ReadReceipts = { [feed.key]: feed.entries, [reviewer.key]: {} }
    const receipts = observeDiscussionFeeds(previous, feeds)
    expect(unreadCounts(receipts, discussions)[discussions[0]!.key]).toBe(1)
    expect(unreadCounts(receipts, feeds)).toEqual({ [feed.key]: 0, [reviewer.key]: 1 })
    expect(previous).toEqual({ [feed.key]: feed.entries, [reviewer.key]: {} })
    expect(observeDiscussionFeeds(receipts, feeds)).toBe(receipts)

    const baseline = observeUnreadFeeds({}, feeds, new Set(['project']))
    expect(
      unreadCounts(observeDiscussionFeeds(baseline, feeds), discussions)[discussions[0]!.key],
    ).toBe(0)
  })

  it('retains Agent counts after opening a discussion and notices subsequent updates', () => {
    const feeds = [feed, reviewer]
    const discussion = discussionFeeds(feeds)[0]!
    const receipts = observeDiscussionFeeds(observeUnreadFeeds({}, feeds, new Set()), feeds)
    const read = acknowledgeFeed(receipts, discussion)
    expect(unreadCounts(read, [discussion])[discussion.key]).toBe(0)
    expect(unreadCounts(read, feeds)).toEqual({ [feed.key]: 1, [reviewer.key]: 1 })
    expect(acknowledgeFeed(read, discussion)).toBe(read)

    const setItem = vi.fn()
    saveReadReceipts(read, { setItem })
    const saved = setItem.mock.calls[0]![1]
    const restored = loadReadReceipts({ getItem: () => saved }).state
    expect(unreadCounts(restored, [discussion])[discussion.key]).toBe(0)
    expect(unreadCounts(restored, feeds)).toEqual({ [feed.key]: 1, [reviewer.key]: 1 })
    const updated = discussionFeeds([
      feed,
      {
        ...reviewer,
        entries: { 'message:review': messageFingerprint({ ...message, content: 'New' }) },
      },
    ])[0]!
    expect(unreadCounts(restored, [updated])[updated.key]).toBe(1)
    expect(observeDiscussionFeeds(restored, feeds)).toBe(restored)
  })
})

describe('independent unread storage', () => {
  it('round-trips fingerprints without modifying navigation or storing conversation contents', () => {
    const receipts = acknowledgeFeed({}, feed)
    const setItem = vi.fn()
    saveReadReceipts(receipts, { setItem })
    const [key, value] = setItem.mock.calls[0]!
    expect(key).toBe(READ_RECEIPTS_STORAGE_KEY)
    expect(value).not.toContain('One')
    expect(loadReadReceipts({ getItem: () => value })).toEqual({ state: receipts, error: null })
    expect(loadReadReceipts({ getItem: () => null })).toEqual({ state: {}, error: null })
  })

  it('reports malformed, incompatible and denied reads instead of silently clearing history', () => {
    for (const raw of [
      'not JSON',
      '{"version":2,"conversations":{}}',
      '{"version":1,"conversations":{"key":1}}',
    ]) {
      expect(loadReadReceipts({ getItem: () => raw })).toMatchObject({
        state: {},
        error: expect.stringMatching(/^Unread status could not be restored:/),
      })
    }
    expect(
      loadReadReceipts({
        getItem: () => {
          throw new Error('denied')
        },
      }).error,
    ).toContain('denied')
    expect(() =>
      saveReadReceipts(
        {},
        {
          setItem: () => {
            throw new Error('full')
          },
        },
      ),
    ).toThrow('full')
  })
})
