import type { Approval } from '../../shared/contracts'

export interface ApprovalSelection {
  id: string | undefined
  index: number
}

export interface ApprovalDraft {
  mode: 'choice' | 'custom'
  choiceIndex: number | null
  customText: string
}

export const EMPTY_APPROVAL_DRAFT: ApprovalDraft = {
  mode: 'choice',
  choiceIndex: null,
  customText: '',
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

export function resolveApprovalAnswer(
  approval: Pick<Approval, 'choices' | 'allowFreeform'>,
  draft: ApprovalDraft | undefined,
): string {
  if (!draft) return ''
  if (approval.choices.length === 0) return approval.allowFreeform ? draft.customText : ''
  if (draft.mode === 'custom') return approval.allowFreeform ? draft.customText : ''
  if (draft.choiceIndex === null) return ''
  return approval.choices[draft.choiceIndex] ?? ''
}

export function selectApprovalChoice(
  draft: ApprovalDraft | undefined,
  choiceIndex: number,
): ApprovalDraft {
  return {
    mode: 'choice',
    choiceIndex,
    customText: draft?.customText ?? '',
  }
}

export function selectApprovalCustom(draft: ApprovalDraft | undefined): ApprovalDraft {
  return {
    mode: 'custom',
    choiceIndex: draft?.choiceIndex ?? null,
    customText: draft?.customText ?? '',
  }
}

export function updateApprovalCustomText(
  draft: ApprovalDraft | undefined,
  customText: string,
): ApprovalDraft {
  return {
    mode: 'custom',
    choiceIndex: draft?.choiceIndex ?? null,
    customText,
  }
}

export function hasApprovalDetails(
  approval: Pick<Approval, 'detail' | 'tool' | 'workspace'>,
): boolean {
  return Boolean(approval.detail.trim() || approval.tool || approval.workspace)
}

export function defaultApprovalDetailsExpanded(approval: Pick<Approval, 'choices'>): boolean {
  return approval.choices.length === 0
}
