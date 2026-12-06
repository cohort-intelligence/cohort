import type { AgentRun, Approval } from '../../shared/contracts'
import { APPROVAL_KIND } from '../../shared/runtime-values'

const phaseLabels: Record<AgentRun['phase'], string> = {
  discussion: 'Responding',
  delegation: 'Working for Coordinator',
  meeting: 'Team discussion',
  recovery: 'Recovery guidance',
}
export const runPhaseLabel = (phase: AgentRun['phase']): string => phaseLabels[phase]

export function approvalsForRun(run: AgentRun, approvals: Approval[]): Approval[] {
  return approvals.filter(
    (approval) =>
      approval.projectId === run.projectId &&
      approval.memberId === run.memberId &&
      approval.discussionId === run.discussionId &&
      approval.runId === run.runId,
  )
}

export function approvalWaitingLabel(approvals: Approval[]): string | null {
  if (!approvals.length) return null
  const permission = approvals.some((approval) => approval.kind === APPROVAL_KIND.permission)
  const question = approvals.some((approval) => approval.kind === APPROVAL_KIND.question)
  if (permission && question) return 'Awaiting permission and your answer'
  return permission ? 'Awaiting permission' : 'Awaiting your answer'
}

export function projectActivity(projectId: string, runs: AgentRun[], approvals: Approval[]) {
  const active = runs.filter((run) => run.projectId === projectId)
  const pending = approvals.filter((approval) => approval.projectId === projectId)
  const waiting = active.filter((run) => approvalsForRun(run, pending).length > 0)
  const orphanApprovals = pending.filter(
    (approval) => !active.some((run) => approvalsForRun(run, [approval]).length > 0),
  )
  return {
    runs: active,
    approvals: pending,
    waitingCount: pending.length,
    waitingRunCount: waiting.length,
    orphanApprovals,
  }
}
