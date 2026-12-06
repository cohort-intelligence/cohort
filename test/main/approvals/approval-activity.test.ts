import { describe, expect, it } from 'vitest'
import type { Approval } from '../../../src/shared/contracts'
import { approvalActivity } from '../../../src/main/approvals/approval-activity'

const permission: Approval = {
  id: 'permission',
  projectId: 'project',
  discussionId: 'discussion',
  runId: null,
  memberId: 'agent',
  kind: 'permission',
  title: 'Run shell',
  detail: 'npm run check',
  choices: [],
  allowFreeform: false,
}

describe('approval decision history', () => {
  it('distinguishes authorization from tool execution', () => {
    expect(approvalActivity(permission, 'approved', '')).toEqual({
      kind: 'approval',
      label: 'Allowed: Run shell',
      detail: 'npm run check\n\nAuthorization granted. Tool execution is reported separately.',
      status: 'complete',
    })
  })

  it('keeps answers, original request details and execution workspace', () => {
    const entry = approvalActivity(
      {
        ...permission,
        kind: 'question',
        title: 'Choose approach',
        workspace: {
          id: 'worktree',
          path: '/project/worktree',
          repositoryPath: '/project',
          branch: 'feature',
          head: 'head',
        },
      },
      'approved',
      'Use the local approach',
    )
    expect(entry.label).toBe('Answered: Choose approach')
    expect(entry.detail).toContain('Answer: Use the local approach')
    expect(entry.detail).toContain('/project/worktree')
    expect(entry.detail).not.toContain('Authorization granted')
  })

  it('retains distinct denial and cancellation labels without reporting execution failures', () => {
    expect(approvalActivity(permission, 'denied', 'Not now')).toMatchObject({
      kind: 'approval',
      label: 'Denied: Run shell',
      status: 'denied',
    })
    expect(approvalActivity(permission, 'cancelled', 'The operation ended.')).toMatchObject({
      label: 'Cancelled: Run shell',
      detail: 'npm run check\n\nResponse: The operation ended.',
      status: 'denied',
    })
  })
})
