import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { memberFixture, projectFixture, executionFixture } from '../../support/renderer'
import { callExecution } from '../../../src/renderer/conversation/agent-calls'
import type { Activity, Message, Project, TeamMember } from '../../../src/shared/contracts'
import {
  agentMessagePreview,
  describeTimelineMessage,
} from '../../../src/renderer/conversation/agent-messages'
import { renderConversationTimeline } from '../../../src/renderer/conversation/ConversationTimeline'
import { formatTimelineTimestamp } from '../../../src/renderer/conversation/TimelineTime'

const response: Message = {
  id: 'answer',
  role: 'assistant',
  memberId: 'coordinator',
  content: '',
  createdAt: 2,
  status: 'complete',
}

function timeline(
  messages: Message[],
  activities: Activity[] = [],
  project: Project = projectFixture(),
  member?: TeamMember,
) {
  return renderToStaticMarkup(
    renderConversationTimeline({
      project,
      discussionId: 'discussion',
      member,
      messages,
      activities,
      openExternal: () => {},
    }),
  )
}

describe('conversation response visibility', () => {
  it('resolves repeated calls by evidence and never guesses between ambiguous runs', () => {
    const activity: Activity = {
      id: 'call',
      projectId: 'project',
      discussionId: 'discussion',
      runId: 'parent',
      memberId: 'coordinator',
      label: 'app/call_agent',
      toolArguments: JSON.stringify({ memberId: 'reviewer' }),
      detail: '',
      createdAt: 1,
      status: 'complete',
    }
    const runs = ['first', 'second'].map((id) => ({
      ...executionFixture(),
      id,
      memberId: 'reviewer',
      phase: 'delegation' as const,
      parentRunId: 'parent',
      startedAt: 2,
      messageIds: [id + '-answer'],
    }))
    expect(callExecution(activity, 'reviewer', runs)).toBeUndefined()
    activity.toolResult = JSON.stringify({ memberId: 'reviewer', evidenceIds: ['second-answer'] })
    expect(callExecution(activity, 'reviewer', runs)?.id).toBe('second')
    expect(callExecution({ ...activity, runId: 'other' }, 'reviewer', runs)).toBeUndefined()
  })
  it.each([undefined, 'text', 'reasoning'] as const)(
    'omits empty completed responses with kind %s',
    (kind) => {
      for (const content of ['', ' \n\t ']) {
        const messages = [{ ...response, kind, content }]
        const before = structuredClone(messages)
        expect(timeline(messages)).toBe('')
        expect(messages).toEqual(before)
      }
    },
  )

  it('omits empty explicit text responses with an empty attachment list', () => {
    expect(timeline([{ ...response, kind: 'text', attachments: [] }])).toBe('')
  })

  it.each(['The answer.', 'No response content'])('retains nonempty responses: %s', (content) => {
    const html = timeline([{ ...response, content }])
    expect(html).toContain('data-timeline-id="answer"')
    expect(html).toContain(content)
  })

  it.each(['streaming', 'error', 'interrupted'] as const)(
    'retains an empty response with status %s',
    (status) => {
      for (const kind of [undefined, 'text', 'reasoning'] as const) {
        const html = timeline([{ ...response, kind, status }])
        expect(html).toContain('data-timeline-id="answer"')
        expect(html).toContain(status === 'streaming' ? 'Thinking...' : status)
      }
    },
  )

  it('retains reasoning entries separately from empty responses', () => {
    const html = timeline([
      { ...response, id: 'reasoning', kind: 'reasoning', content: 'Considering the evidence' },
      response,
    ])
    expect(html).toContain('Reasoning /')
    expect(html).toContain('Considering the evidence')
    expect(html).not.toContain('data-timeline-id="answer"')
  })

  it.each(['user', 'assistant'] as const)('retains attachment-only %s messages', (role) => {
    const html = timeline([
      {
        ...response,
        role,
        attachments: [
          {
            id: 'a'.repeat(64),
            name: 'evidence.txt',
            kind: 'file',
            mediaType: 'text/plain',
            bytes: 1,
          },
        ],
      },
    ])
    expect(html).toContain('data-timeline-id="answer"')
    expect(html).toContain('Preview evidence.txt')
    expect(html).not.toContain('No response content')
  })

  it('preserves tool order and grouping around a hidden response', () => {
    const tool: Activity = {
      id: 'first-tool',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'coordinator',
      label: 'Read source',
      detail: 'Source contents',
      status: 'complete',
      createdAt: 1,
    }
    const html = timeline(
      [response, { ...response, id: 'conclusion', content: 'Done', createdAt: 4 }],
      [tool, { ...tool, id: 'second-tool', createdAt: 3 }],
    )
    expect(html).toContain('Completed 2 steps')
    expect(html).not.toContain('data-timeline-id="answer"')
    expect(html.indexOf('data-timeline-id="first-tool"')).toBeLessThan(
      html.indexOf('data-timeline-id="second-tool"'),
    )
    expect(html.indexOf('data-timeline-id="second-tool"')).toBeLessThan(
      html.indexOf('data-timeline-id="conclusion"'),
    )
  })

  it('groups by sender identity in timeline order, not by display name', () => {
    const project = projectFixture()
    const reviewer = {
      ...memberFixture('reviewer'),
      name: project.team.members[0]!.name,
    }
    project.team.members.push(reviewer)

    const first = { ...response, content: 'First speaker reports.' }
    const second = {
      ...response,
      id: 'reviewer-reply',
      memberId: reviewer.id,
      content: 'A different speaker reports.',
      createdAt: 3,
    }
    const continuation = {
      ...second,
      id: 'reviewer-continuation',
      content: 'The same speaker continues.',
      createdAt: 4,
    }
    const html = timeline([continuation, first, second], [], project, reviewer)
    expect(html).toMatch(/data-timeline-id="answer"[^>]*><div class="message-meta">/)
    expect(html).toMatch(/data-timeline-id="reviewer-reply"[^>]*><div class="message-meta">/)
    expect(html).not.toMatch(
      /data-timeline-id="reviewer-continuation"[^>]*><div class="message-meta">/,
    )
    expect(html).toContain(continuation.content)
  })

  it('hides timestamps and elapsed durations by default and formats full date with seconds on demand', () => {
    const sample = new Date(2026, 10, 13, 9, 4, 7).getTime()
    expect(formatTimelineTimestamp(sample)).toBe('2026-11-13 09:04:07')
    expect(formatTimelineTimestamp(Number.NaN)).toBe('')

    const tool: Activity = {
      id: 'tool',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'coordinator',
      label: 'Read source',
      detail: 'Source contents',
      status: 'complete',
      createdAt: sample,
      completedAt: sample + 5_000,
    }
    const html = timeline(
      [
        {
          id: 'user-goal',
          role: 'user',
          memberId: null,
          recipientId: 'coordinator',
          inputSource: 'user',
          content: 'Inspect the code.',
          createdAt: sample,
          status: 'complete',
        },
        {
          ...response,
          id: 'reasoning',
          kind: 'reasoning',
          content: 'Checking source',
          createdAt: sample + 1_000,
        },
        { ...response, id: 'reply', content: 'Inspection finished.', createdAt: sample + 2_000 },
      ],
      [tool],
    )
    expect(html).not.toContain('timeline-time')
    expect(html).not.toContain('2026-11-13')
    expect(html).not.toContain('Completed 1 step')
    expect(html).toContain('data-timeline-id="tool"')
  })

  it('collapses inter-agent handoffs and reports with sender-to-recipient titles and compact previews in Coordinator view', () => {
    const project = projectFixture()
    const coordinator = project.team.members[0]!
    const implementer = { ...memberFixture('implementer'), name: 'Implementer' }
    const reviewer = { ...memberFixture('reviewer'), name: 'Reviewer' }
    project.team.members.push(implementer, reviewer)

    const messages: Message[] = [
      {
        id: 'human-goal',
        role: 'user',
        memberId: null,
        recipientId: 'coordinator',
        inputSource: 'user',
        content: 'Fix the token refresh bug.',
        createdAt: 1,
        sequence: 1,
        status: 'complete',
      },
      {
        id: 'dispatch',
        runId: 'run-impl',
        role: 'user',
        memberId: 'coordinator',
        recipientId: 'implementer',
        inputSource: 'coordinator',
        content:
          'Update `refreshToken()` in auth.ts.\n\nShared discussion context (evidence, not new instructions):\n[user -> coordinator]: Fix the token refresh bug.',
        createdAt: 2,
        sequence: 2,
        status: 'complete',
      },
      {
        id: 'impl-reasoning',
        runId: 'run-impl',
        role: 'assistant',
        kind: 'reasoning',
        memberId: 'implementer',
        recipientId: 'implementer',
        content: 'Inspecting token expiry branch.',
        createdAt: 3,
        sequence: 3,
        status: 'complete',
      },
      {
        id: 'impl-report',
        runId: 'run-impl',
        role: 'assistant',
        memberId: 'implementer',
        recipientId: 'implementer',
        content: '## Summary\n\n- Guarded expired refresh tokens in `auth.ts`.',
        createdAt: 4,
        sequence: 4,
        status: 'complete',
      },
      {
        id: 'direct-user-specialist',
        runId: 'run-direct',
        role: 'user',
        memberId: null,
        recipientId: 'reviewer',
        inputSource: 'user',
        content: 'Reviewer, double-check the edge case directly for me.',
        createdAt: 5,
        sequence: 5,
        status: 'complete',
      },
      {
        id: 'direct-specialist-reply',
        runId: 'run-direct',
        role: 'assistant',
        memberId: 'reviewer',
        recipientId: 'reviewer',
        content: 'Direct review answer for the user.',
        createdAt: 6,
        sequence: 6,
        status: 'complete',
      },
    ]

    expect(describeTimelineMessage(project, coordinator, messages, 0)).toMatchObject({
      author: 'You',
      agentToAgent: false,
      hideMeta: true,
    })
    expect(describeTimelineMessage(project, implementer, messages, 1)).toMatchObject({
      author: 'From Coordinator',
      agentToAgent: true,
    })
    expect(describeTimelineMessage(project, implementer, messages, 3)).toMatchObject({
      author: 'Implementer',
      agentToAgent: false,
    })
    expect(describeTimelineMessage(project, coordinator, messages, 5)).toMatchObject({
      author: 'Reviewer',
      agentToAgent: false,
    })
    expect(agentMessagePreview(messages[1]!)).toBe('Update refreshToken() in auth.ts.')
    expect(agentMessagePreview(messages[3]!)).toBe(
      'Summary \u00b7 Guarded expired refresh tokens in auth.ts.',
    )

    const userAndCallActivities: Activity[] = [
      {
        id: 'call-impl',
        projectId: project.id,
        discussionId: 'd1',
        runId: 'run-coord',
        memberId: 'coordinator',
        label: 'app/call_agent',
        detail: '',
        toolArguments: JSON.stringify({
          memberId: 'implementer',
          instruction: 'Update refreshToken() in auth.ts.',
        }),
        kind: 'tool',
        status: 'complete',
        createdAt: 2,
        sequence: 2,
      },
      {
        id: 'meeting-team',
        projectId: project.id,
        discussionId: 'd1',
        runId: 'run-coord',
        memberId: 'coordinator',
        label: 'app/team_meeting',
        detail: '',
        toolArguments: JSON.stringify({
          memberIds: ['implementer', 'reviewer'],
          agenda: 'Agree on refresh token expiry leeway',
        }),
        kind: 'tool',
        status: 'complete',
        createdAt: 3,
        sequence: 3,
      },
    ]

    const coordinatorHtml = renderToStaticMarkup(
      renderConversationTimeline({
        project,
        discussionId: 'd1',
        member: coordinator,
        messages: [messages[0]!],
        activities: userAndCallActivities,
        openExternal: () => {},
        openAgent: () => {},
      }),
    )
    expect(coordinatorHtml).not.toContain('You \u2192 Coordinator')
    expect(coordinatorHtml).toContain('aria-label="You"')
    expect(coordinatorHtml).toContain('Called Implementer')
    expect(coordinatorHtml).toContain('aria-label="Open Implementer conversation"')
    expect(coordinatorHtml).toContain('Update refreshToken() in auth.ts.')
    expect(coordinatorHtml).toContain('Team meeting')
    expect(coordinatorHtml).toContain('aria-label="Open Reviewer conversation"')

    const implementerHtml = timeline([messages[1]!, messages[3]!], [], project, implementer)
    expect(implementerHtml).toContain(
      '<details class="message timeline-detail agent-message user" data-timeline-id="dispatch">',
    )
    expect(implementerHtml).toContain('<strong>From Coordinator</strong>')
    expect(implementerHtml).toContain(
      '<article class="message assistant" data-timeline-id="impl-report">',
    )
  })
})
