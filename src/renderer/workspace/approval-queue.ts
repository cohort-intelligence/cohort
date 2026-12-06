import type { Approval } from '../../shared/contracts'

export interface ApprovalSelection {
  id: string | undefined
  index: number
}

export function approvalSelection(
  approvals: readonly Pick<Approval, 'id'>[],
  previous: ApprovalSelection,
): ApprovalSelection {
  const retained = approvals.findIndex((approval) => approval.id === previous.id)
  const index =
    retained >= 0 ? retained : Math.max(0, Math.min(previous.index, approvals.length - 1))
  return { id: approvals[index]?.id, index }
}
