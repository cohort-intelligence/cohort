import { describe, expect, it } from 'vitest'
import type { Activity, Message } from '../../src/shared/contracts'
import { messageSchema } from '../../src/shared/contracts'
import { conversationTimeline, nextTimelineSequence } from '../../src/shared/conversation-timeline'

function message(id: string, createdAt: number, sequence?: number): Message {
  return {
    id,
    role: 'assistant',
    memberId: 'agent',
    content: id,
    status: 'complete',
    createdAt,
    sequence,
  }
}

function activity(id: string, createdAt: number, sequence?: number): Activity {
  return {
    id,
    projectId: 'project',
    discussionId: 'discussion',
    runId: null,
    memberId: 'agent',
    label: 'view',
    detail: 'feature.ts',
    status: 'running',
    createdAt,
    sequence,
  }
}

describe('chronological conversation timeline', () => {
  it('interleaves messages, reasoning and all tool activities without mutating stored arrays', () => {
    const messages = [
      message('second answer', 30),
      { ...message('reasoning', 5), kind: 'reasoning' as const },
      message('first answer', 16),
      { ...message('question', 1), role: 'user' as const },
    ]
    const activities = Array.from({ length: 10 }, (_, index) =>
      activity(`tool-${index}`, 6 + index),
    ).reverse()
    const before = structuredClone({ messages, activities })
    expect(conversationTimeline(messages, activities).map((entry) => entry.item.id)).toEqual([
      'question',
      'reasoning',
      ...Array.from({ length: 10 }, (_, index) => `tool-${index}`),
      'first answer',
      'second answer',
    ])
    expect({ messages, activities }).toEqual(before)
  })

  it('uses recorded sequence for same-millisecond events and keeps legacy ties stable', () => {
    const messages = [message('answer', 10, 4), message('reasoning', 10, 2)]
    const activities = [activity('read', 10, 3)]
    expect(conversationTimeline(messages, activities).map((entry) => entry.item.id)).toEqual([
      'reasoning',
      'read',
      'answer',
    ])
    expect(
      conversationTimeline(
        [message('old-1', 1), message('old-2', 1)],
        [activity('old-tool', 1)],
      ).map((entry) => entry.item.id),
    ).toEqual(['old-1', 'old-2', 'old-tool'])
  })

  it('does not move streaming content or a completed tool away from its first appearance', () => {
    const messages = [message('stream', 1, 1), message('next answer', 3, 3)]
    const tool = activity('read', 2, 2)
    const order = () => conversationTimeline(messages, [tool]).map((entry) => entry.item.id)
    expect(order()).toEqual(['stream', 'read', 'next answer'])
    messages[0]!.content = 'Final content received after the tool completed'
    tool.status = 'complete'
    expect(order()).toEqual(['stream', 'read', 'next answer'])
  })

  it('continues sequence after restored records even when their arrays are not sorted', () => {
    expect(
      nextTimelineSequence(
        [message('old', 1, 30), message('new', 2, 4)],
        [activity('tool', 1, 50), activity('legacy', 2)],
      ),
    ).toBe(51)
    expect(nextTimelineSequence([], [])).toBe(1)
    expect(
      nextTimelineSequence([message('task input', 10, 1)], [], [message('discussion', 10, 40)]),
    ).toBe(41)
  })

  it('accepts old message records and retains optional reasoning and ordering metadata', () => {
    const old = message('legacy', 1)
    expect(messageSchema.parse(old).kind).toBeUndefined()
    expect(messageSchema.parse({ ...old, kind: 'reasoning', sequence: 12 })).toMatchObject({
      kind: 'reasoning',
      sequence: 12,
    })
  })
})
