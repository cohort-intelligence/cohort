import { describe, expect, it } from 'vitest'
import { activitySchema, type Activity, type Message } from '../../../src/shared/contracts'
import { conversationTimeline } from '../../../src/shared/conversation-timeline'
import {
  activitySections,
  activitySummary,
} from '../../../src/renderer/conversation/activity-groups'

function activity(id: string, overrides: Partial<Activity> = {}): Activity {
  return {
    id,
    projectId: 'project',
    discussionId: 'discussion',
    runId: null,
    memberId: 'agent',
    label: 'Read file',
    detail: 'feature.ts',
    createdAt: 1_000,
    completedAt: 3_000,
    status: 'complete',
    ...overrides,
  }
}

describe('compact conversation activity', () => {
  it('groups adjacent tools without hiding decisions or changing chronological order', () => {
    const message: Message = {
      id: 'answer',
      role: 'assistant',
      memberId: 'agent',
      content: 'Conclusion',
      createdAt: 6_000,
      status: 'complete',
    }
    const activities = [
      activity('read'),
      activity('search', { createdAt: 2_000 }),
      activity('decision', { createdAt: 4_000, kind: 'approval' }),
      activity('created', {
        createdAt: 4_500,
        agentCreation: {
          memberId: 'reviewer',
          name: 'PR Reviewer',
          role: 'reviewer',
          instructionsPreview: 'Review pull requests.',
          capabilities: [],
        },
      }),
      activity('updated', {
        createdAt: 4_750,
        agentUpdate: {
          memberId: 'reviewer',
          name: 'PR Reviewer',
          role: 'reviewer',
          instructionsPreview: 'Review pull requests carefully.',
          capabilities: [],
          changedFields: ['Instructions'],
        },
      }),
      activity('check', { createdAt: 5_000 }),
      activity('after-answer', { createdAt: 7_000 }),
    ]
    const before = structuredClone(activities)
    const sections = activitySections(conversationTimeline([message], activities))
    expect(sections.map((section) => section.kind)).toEqual([
      'activities',
      'activity',
      'activity',
      'activity',
      'activities',
      'message',
      'activities',
    ])
    expect(
      sections.flatMap((section) =>
        section.kind === 'activities' ? section.items.map((item) => item.id) : [section.item.id],
      ),
    ).toEqual([
      'read',
      'search',
      'decision',
      'created',
      'updated',
      'check',
      'answer',
      'after-answer',
    ])
    expect(activities).toEqual(before)
  })

  it('summarizes completed step counts without displaying elapsed duration timers', () => {
    expect(
      activitySummary([
        activity('first'),
        activity('second', { createdAt: 4_000, completedAt: 66_000 }),
      ]),
    ).toEqual({ running: false, label: 'Completed 2 steps' })
    expect(activitySummary([activity('legacy', { completedAt: undefined })])).toEqual({
      running: false,
      label: 'Completed 1 step',
    })
  })

  it('shows running, failed and denied work without claiming successful completion', () => {
    expect(
      activitySummary([activity('running', { status: 'running', completedAt: undefined })]),
    ).toEqual({ running: true, label: 'Working on 1 step' })
    expect(activitySummary([activity('failure', { status: 'failed' })]).label).toBe(
      '1 step / includes failures',
    )
    expect(activitySummary([activity('denial', { status: 'denied' })]).label).toBe(
      '1 step / includes denied operations',
    )
  })

  it('retains the optional activity metadata while accepting stored legacy records', () => {
    const legacy = activity('legacy', { completedAt: undefined })
    expect(activitySchema.parse(legacy).kind).toBeUndefined()
    expect(activitySchema.parse(activity('decision', { kind: 'approval' }))).toMatchObject({
      kind: 'approval',
      completedAt: 3_000,
    })
  })
})
