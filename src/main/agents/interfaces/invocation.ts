import type {
  ApprovalAnswer,
  Message,
  Project,
  SharedKnowledge,
  SourceWorkspace,
  TeamMember,
} from '../../../shared/contracts'
import type { AgentEvent, AgentTextDelta } from '../runtime/interfaces/events'
import type { HumanPrompt } from '../runtime/interfaces/permissions'
import type { AgentConnection, AgentImage } from '../runtime/interfaces/runtime'
import type { AgentTool } from '../runtime/interfaces/tools'
import type { NativeModelProviderKind } from '../../../shared/model-provider'

export type HarnessTools = AgentTool[]
export type HarnessEvent = AgentEvent

export interface RunContext {
  key: string
  sessionId?: string
  project: Project
  member: TeamMember
  directory: string
  readOnly: boolean
  history: Message[]
  attachments?: AgentImage[]
  historyAttachments?: AgentImage[]
  knowledge: SharedKnowledge[]
  runId?: string
  coordination?: boolean
  compaction?: boolean
  purpose?: 'discussion' | 'delegation' | 'meeting' | 'recovery'
  inputSource?: 'user' | 'coordinator'
  senderId?: string
  workspace?: SourceWorkspace
}

export interface RunCallbacks {
  signal?: AbortSignal
  event(event: HarnessEvent): void
  bufferedOutput?(events: AgentTextDelta[]): void
  ask(prompt: HumanPrompt): Promise<ApprovalAnswer>
  releaseApprovals(): void
  validateContext?(): Promise<void>
  withWorkspace?<T>(work: () => Promise<T>): Promise<T>
}

export interface Harness {
  connect(): Promise<AgentConnection>
  resetAccount(provider: NativeModelProviderKind): Promise<void>
  run(
    context: RunContext,
    prompt: string,
    tools: HarnessTools,
    callbacks: RunCallbacks,
  ): Promise<void>
  abort(key: string): Promise<void>
  stop(): Promise<void>
}
