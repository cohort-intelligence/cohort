import type {
  ApprovalAnswer,
  Plugin,
  ReasoningEffort,
  TeamMember,
  WorkspaceSnapshot,
} from '../../../../shared/contracts'
import type { AgentEvent, AgentResult, AgentTextDelta } from './events'
import type { AgentPermissionDecision, AgentPermissionRequest, HumanPrompt } from './permissions'
import type { AgentTool } from './tools'
import type { ToolSettings } from '../../../../shared/tool-settings'
import type {
  DirectModelProvider,
  ModelProvider,
  NativeModelProviderKind,
} from '../../../../shared/model-provider'

export type AgentConnection = WorkspaceSnapshot['connection']
export type AgentModel = AgentConnection['models'][number]

export interface AgentImage {
  type: 'blob'
  data: string
  mimeType: string
  displayName?: string
}

export interface AgentAccess {
  readOnly: boolean
  scope: string[]
  allowedHostTools: string[]
  managedTools?: boolean
}

export interface AgentRequest {
  key: string
  agent: {
    id: string
    concurrencyKey: string
    model: string | null
    provider?: ModelProvider | DirectModelProvider
    apiKey?: string
    providerId?: string
    environment?: Record<string, string>
    reasoningEffort?: ReasoningEffort | null
    contextTier?: TeamMember['contextTier']
  }
  directory: string
  discoverProjectInstructions?: boolean
  systemPrompt: string
  prompt: string
  history: string
  sessionContext: string
  plugins: Plugin[]
  tools: AgentTool[]
  access: AgentAccess
  attachments?: AgentImage[]
  historyAttachments?: AgentImage[]
  tooling?: {
    sessionId: string
    projectId?: string
    settings: ToolSettings
    enabled: boolean
    disabled?: string[]
  }
}

export interface AgentRunOptions {
  signal?: AbortSignal
  onEvent?(event: AgentEvent): void
  // The routing boundary drains already-observed, redacted text during teardown.
  onBufferedOutput?(events: AgentTextDelta[]): void
  authorize?(request: AgentPermissionRequest): Promise<AgentPermissionDecision>
  ask?(prompt: HumanPrompt): Promise<ApprovalAnswer>
  validateContext?(): Promise<void>
  releaseApprovals?(): void
  withWorkspace?<T>(work: () => Promise<T>): Promise<T>
}

export interface AgentRuntime {
  readonly kind: string
  connect(): Promise<AgentConnection>
  resetAccount?(provider: NativeModelProviderKind): Promise<void>
  invoke(request: AgentRequest, options?: AgentRunOptions): Promise<AgentResult>
  abort(key: string): Promise<void>
  stop(): Promise<void>
}
