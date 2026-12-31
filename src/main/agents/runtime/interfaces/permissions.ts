import type { ApprovalAnswer } from '../../../../shared/contracts'
import type { ToolApprovalRequest } from '../../../../shared/tool-settings'

export interface HumanPrompt {
  title: string
  detail: string
  approveLabel?: string
  choices?: string[]
  allowFreeform?: boolean
  reconsider?: () => Promise<ApprovalAnswer | undefined>
  toolApproval?: {
    request: ToolApprovalRequest
    unavailable?(): boolean
    resolve(answer: ApprovalAnswer, isPending?: () => boolean): Promise<ApprovalAnswer>
    evaluate(): Promise<ApprovalAnswer | undefined>
  }
}

interface PermissionBase {
  toolCallId?: string
  managedApprovalRequired?: boolean
  requestSandboxBypass?: boolean
  requestSandboxBypassReason?: string
  requestSandboxPermissive?: boolean
}

export type AgentPermissionRequest = PermissionBase &
  (
    | { kind: 'read'; path: string; resolvedPath?: string; intention: string }
    | {
        kind: 'write'
        fileName: string
        resolvedPath?: string
        intention: string
        diff?: string
        newFileContents?: string
      }
    | { kind: 'shell'; fullCommandText: string; intention: string }
    | {
        kind: 'mcp'
        serverName: string
        toolName: string
        toolTitle?: string
        args?: unknown
        readOnly?: boolean
      }
    | { kind: 'url'; url: string; intention: string }
    | { kind: 'custom-tool'; toolName: string; toolDescription?: string; args?: unknown }
    | { kind: 'unsupported'; capability: string }
  )

export type AgentPermissionDecision =
  | { kind: 'approve-once' }
  | { kind: 'reject'; feedback?: string }
