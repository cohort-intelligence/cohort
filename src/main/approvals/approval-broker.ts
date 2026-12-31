import { randomUUID } from 'node:crypto'
import type { Approval, ApprovalAnswer, SourceWorkspace } from '../../shared/contracts'
import { APPROVAL_KIND } from '../../shared/runtime-values'
import type { Operation } from '../agents/operations'
import type { HumanPrompt } from './permissions'
import type { ToolAuthorizationSource, ToolGrantScope } from '../../shared/tool-settings'

export interface ApprovalPrompt extends HumanPrompt {
  choices?: string[]
  allowFreeform?: boolean
}

export type ApprovalOutcome = 'approved' | 'denied' | 'cancelled'

interface PendingApproval {
  approval: Approval
  operationId: string
  runId: string
  resolve: (answer: ApprovalAnswer) => void
  reconsider?: HumanPrompt['reconsider']
  toolApproval?: HumanPrompt['toolApproval']
  responding?: boolean
}

export class ApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>()

  constructor(
    private readonly isActive: (operationId: string) => boolean,
    private readonly publish: () => void,
    private readonly activity?: (operationId: string, memberId: string, runId: string) => void,
    private readonly settled?: (
      approval: Approval,
      outcome: ApprovalOutcome,
      answer: string,
      decision?: ApprovalAnswer,
    ) => void,
  ) {}

  get size(): number {
    return this.pending.size
  }

  snapshot(): Approval[] {
    return [...this.pending.values()].map((pending) => pending.approval)
  }

  ask(
    operation: Operation,
    runId: string,
    memberId: string,
    prompt: ApprovalPrompt,
    kind?: Approval['kind'],
    workspace?: SourceWorkspace,
  ): Promise<ApprovalAnswer> {
    if (operation.controller.signal.aborted || !this.isActive(operation.id)) {
      return Promise.resolve({ approved: false, answer: 'The operation has stopped.' })
    }
    const approvalKind =
      kind ??
      (prompt.choices !== undefined || prompt.allowFreeform !== undefined
        ? APPROVAL_KIND.question
        : APPROVAL_KIND.permission)
    if (prompt.toolApproval && approvalKind !== APPROVAL_KIND.permission)
      throw new Error('Tool authorization cannot be attached to a question.')
    const approval: Approval = {
      id: randomUUID(),
      projectId: operation.projectId,
      discussionId: operation.discussionId,
      runId,
      memberId,
      kind: approvalKind,
      title: prompt.title,
      detail: prompt.detail,
      ...(prompt.approveLabel ? { approveLabel: prompt.approveLabel } : {}),
      choices: prompt.choices ?? [],
      allowFreeform: prompt.allowFreeform ?? false,
      workspace: workspace && structuredClone(workspace),
      ...(prompt.toolApproval ? { tool: prompt.toolApproval.request } : {}),
    }
    const answer = new Promise<ApprovalAnswer>((resolve) => {
      this.pending.set(approval.id, {
        approval,
        operationId: operation.id,
        runId,
        resolve,
        reconsider: prompt.reconsider,
        toolApproval: prompt.toolApproval,
      })
    })
    this.activity?.(operation.id, memberId, runId)
    this.publish()
    return answer
  }

  async respond(
    approvalId: string,
    approved: boolean,
    answer: string,
    scope?: ToolGrantScope,
    source?: ToolAuthorizationSource,
  ): Promise<void> {
    const pending = this.pending.get(approvalId)
    if (!pending) throw new Error('This approval is no longer pending.')
    if (pending.responding) throw new Error('This approval is already being processed.')
    if (scope && (!approved || !pending.approval.tool?.scopes.includes(scope)))
      throw new Error('This request does not support the selected tool authorization scope.')
    if (
      approved &&
      pending.approval.kind === APPROVAL_KIND.question &&
      !pending.approval.allowFreeform &&
      !pending.approval.choices.includes(answer)
    ) {
      throw new Error('Choose one of the offered answers.')
    }

    pending.responding = true
    try {
      let response: ApprovalAnswer = {
        approved,
        answer,
        ...(scope ? { scope } : {}),
        ...(source ? { source } : {}),
      }
      if (approved && pending.toolApproval)
        response = await pending.toolApproval.resolve(
          response,
          () => this.pending.get(approvalId) === pending && this.isActive(pending.operationId),
        )
      if (this.pending.get(approvalId) !== pending || !this.isActive(pending.operationId))
        throw new Error('This approval is no longer pending.')
      this.pending.delete(approvalId)
      this.activity?.(pending.operationId, pending.approval.memberId, pending.runId)
      const outcome = response.approved ? 'approved' : 'denied'
      if (pending.toolApproval || response.source)
        this.settled?.(pending.approval, outcome, response.answer, response)
      else this.settled?.(pending.approval, outcome, response.answer)
      pending.resolve(response)
      this.publish()
    } finally {
      pending.responding = false
    }
  }

  cancelUnavailable(): void {
    for (const [id, pending] of this.pending) {
      if (!pending.toolApproval?.unavailable?.()) continue
      this.pending.delete(id)
      const answer = 'This capability is no longer available.'
      this.settled?.(pending.approval, 'cancelled', answer)
      pending.resolve({ approved: false, answer })
    }
  }

  async reconsider(): Promise<void> {
    for (const [id, pending] of this.pending) {
      if (pending.responding) continue
      const evaluate = pending.toolApproval?.evaluate ?? pending.reconsider
      if (!evaluate) continue
      const response = await evaluate()
      if (response?.approved && this.pending.get(id) === pending && !pending.responding)
        await this.respond(id, true, response.answer, undefined, response.source)
    }
  }

  release(operationId: string, runId?: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.operationId !== operationId || (runId && pending.runId !== runId)) continue
      this.pending.delete(id)
      this.settled?.(pending.approval, 'cancelled', 'The operation was stopped or ended.')
      pending.resolve({ approved: false, answer: 'The operation was stopped or ended.' })
    }
    this.publish()
  }

  shutdown(): void {
    for (const pending of this.pending.values()) {
      this.settled?.(pending.approval, 'cancelled', 'The workspace shut down.')
      pending.resolve({ approved: false, answer: 'The workspace shut down.' })
    }
    this.pending.clear()
  }
}
