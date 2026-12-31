import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { memberFixture, projectFixture } from '../../support/renderer'
import { agentRunSchema, type AgentRun, type Approval } from '../../../src/shared/contracts'
import { ProjectActivity } from '../../../src/renderer/workspace/ProjectActivity'
import { SidebarDiscussions } from '../../../src/renderer/workspace/SidebarDiscussions'
import {
  approvalsForRun,
  approvalWaitingLabel,
  projectActivity,
} from '../../../src/renderer/workspace/runtime-feedback'

const run: AgentRun = {
  projectId: 'project',
  discussionId: 'discussion',
  runId: null,
  memberId: 'agent',
  owner: 'coordinator',
  phase: 'delegation',
}
const approval: Approval = {
  ...run,
  id: 'approval',
  kind: 'permission',
  title: 'Read file',
  detail: '',
  choices: [],
  allowFreeform: false,
}

describe('runtime feedback', () => {
  it('scopes sidebar status to each discussion and prioritizes pending decisions over work', () => {
    const render = (approvals: Approval[]) =>
      renderToStaticMarkup(
        createElement(SidebarDiscussions, {
          personal: false,
          discussions: [
            {
              id: run.discussionId,
              projectId: run.projectId,
              memberId: run.memberId,
              title: 'Plan',
              titleSource: 'user',
              createdAt: 1,
              updatedAt: 1,
              archived: false,
              contextFiles: [],
              messages: [],
              status: 'running',
              error: null,
            },
          ],
          discussionId: undefined,
          unreadByDiscussion: { discussion: true },
          runs: [run, { ...run, memberId: 'reviewer' }, { ...run, discussionId: 'other' }],
          approvals,
          pending: false,
          settingsOpen: false,
          disabled: false,
          hidden: false,
          createDiscussion: vi.fn(),
          selectDiscussion: vi.fn(),
          rename: vi.fn(),
          archive: vi.fn(),
          deleteDiscussion: vi.fn(),
        }),
      )
    expect(render([{ ...approval, projectId: 'other' }])).toContain('2 working · Unread updates')
    const waiting = render([approval])
    expect(waiting).toContain('Awaiting permission · Unread updates')
    expect(waiting).not.toContain('2 working')
    expect(waiting).toContain('aria-describedby="discussion-status-discussion"')
  })

  it('retains legacy and timed run schema compatibility', () => {
    expect(agentRunSchema.parse(run)).toEqual(run)
    expect(agentRunSchema.parse({ ...run, startedAt: 1_000, lastActivityAt: 2_000 })).toMatchObject(
      {
        startedAt: 1_000,
        lastActivityAt: 2_000,
      },
    )
  })

  it('matches all invocation coordinates and distinguishes questions from permissions', () => {
    const others: Approval[] = [
      { ...approval, id: 'project', projectId: 'other' },
      { ...approval, id: 'member', memberId: 'other' },
      { ...approval, id: 'discussion', discussionId: 'other' },
      { ...approval, id: 'task', runId: 'task' },
    ]
    expect(approvalsForRun(run, others)).toEqual([])
    expect(approvalsForRun(run, [...others, approval])).toEqual([approval])
    expect(approvalWaitingLabel([])).toBeNull()
    expect(approvalWaitingLabel([approval])).toBe('Awaiting permission')
    const question = { ...approval, id: 'question', kind: 'question' as const }
    expect(approvalWaitingLabel([question])).toBe('Awaiting your answer')
    expect(approvalWaitingLabel([approval, question])).toBe('Awaiting permission and your answer')
  })

  it('scopes the overview and counts orphan approvals without inventing active runs', () => {
    const orphan = { ...approval, id: 'orphan', runId: 'unmatched-task' }
    const activity = projectActivity(
      'project',
      [run, { ...run, projectId: 'other' }],
      [approval, { ...approval, id: 'second' }, orphan, { ...approval, projectId: 'other' }],
    )
    expect(activity.runs).toEqual([run])
    expect(activity.waitingCount).toBe(3)
    expect(activity.waitingRunCount).toBe(1)
    expect(activity.approvals).toHaveLength(3)
    expect(activity.orphanApprovals).toEqual([orphan])
  })

  it('renders expandable inline work with immediately navigable origins and no elapsed timers', () => {
    const project = projectFixture()
    project.team.members.push(memberFixture('agent'))
    const props = {
      project,
      runs: [
        {
          ...run,
          startedAt: 1_000,
          lastActivityAt: 5_000,
          workspace: {
            id: 'source-id',
            path: 'Q:\\Repos\\atlas-design',
            repositoryPath: 'Q:\\Repos\\atlas-design',
            branch: 'main',
            head: 'abc12345',
          },
        },
      ],
      approvals: [approval],
      discussions: [],
      executions: [],
      checks: [],
      open: vi.fn(),
    }
    const markup = renderToStaticMarkup(createElement(ProjectActivity, props))
    expect(markup).toContain('aria-label="Project activity"')
    expect(markup).toContain('1 active Agent')
    expect(markup).toContain('1 pending request')
    expect(markup).toContain('agent is busy')
    expect(markup).toContain('Coordinator invocation')
    expect(markup).toContain('Awaiting permission')
    expect(markup).toContain('View running discussion')
    expect(markup).not.toContain('Elapsed')
    expect(markup).not.toContain('Last activity')
    expect(markup).not.toContain('runtime-work-timing')
    expect(markup).not.toContain('atlas-design')
    expect(markup).not.toContain('main')
    expect(markup).toContain('<details class="project-activity-details" open=""')
    expect(markup).not.toContain('active-work-banner')
    const multiple = renderToStaticMarkup(
      createElement(ProjectActivity, {
        ...props,
        runs: [run, { ...run, memberId: 'second', runId: 'second-run' }],
      }),
    )
    expect(multiple).toContain('<details')
    expect(multiple).toContain('2 active Agents')
    expect(multiple).toContain('View running discussion')
  })

  it('shows unmatched requests without timing and stays empty for an idle project', () => {
    const props = {
      project: projectFixture(),
      runs: [],
      approvals: [approval],
      discussions: [],
      executions: [],
      checks: [],
      open: vi.fn(),
    }
    const markup = renderToStaticMarkup(createElement(ProjectActivity, props))
    expect(markup).toContain('0 active Agents')
    expect(markup).toContain('No matching active invocation')
    expect(markup).toContain('View pending request')
    expect(markup).not.toContain('Elapsed')
    expect(renderToStaticMarkup(createElement(ProjectActivity, { ...props, approvals: [] }))).toBe(
      '',
    )
  })
})
