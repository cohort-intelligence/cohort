import type { Approval, ApprovalAnswer } from '../../shared/contracts'
import { workspaceLabel } from '../../shared/project-workspace'
import { ACTIVITY_KIND, ACTIVITY_STATUS, APPROVAL_KIND } from '../../shared/runtime-values'
import type { ApprovalOutcome } from './approval-broker'

export function approvalActivity(
  approval: Approval,
  outcome: ApprovalOutcome,
  answer: string,
  decision?: ApprovalAnswer,
) {
  const question = approval.kind === APPROVAL_KIND.question
  const action =
    outcome === 'cancelled'
      ? 'Cancelled'
      : outcome === 'denied'
        ? 'Denied'
        : question
          ? 'Answered'
          : 'Allowed'
  const details = [
    approval.detail,
    answer && `${question && outcome === 'approved' ? 'Answer' : 'Response'}: ${answer}`,
    approval.workspace && `Execution workspace: ${workspaceLabel(approval.workspace)}`,
    decision?.scope && `Authorization scope: ${decision.scope}.`,
    decision?.source && `Authorization source: ${decision.source}.`,
    !question &&
      outcome === 'approved' &&
      'Authorization granted. Tool execution is reported separately.',
  ]
  return {
    kind: ACTIVITY_KIND.approval,
    label: `${action}: ${approval.title}`,
    detail: details.filter(Boolean).join('\n\n'),
    status: outcome === 'approved' ? ACTIVITY_STATUS.complete : ACTIVITY_STATUS.denied,
  }
}
