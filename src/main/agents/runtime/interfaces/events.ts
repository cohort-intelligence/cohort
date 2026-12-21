import type { ExecutionUsage } from '../../../../shared/contracts/runtime'
import type { McpIssue } from '../../../../shared/conversation-plugins'
import type { ToolAuthorizationSource } from '../../../../shared/tool-settings'

export type AgentEvent =
  | { type: 'runtime_activity' }
  // An increment since the previous usage event of the same invocation.
  | { type: 'usage'; usage: ExecutionUsage }
  | { type: 'delta'; id: string; content: string }
  | { type: 'message'; id: string; content: string }
  | { type: 'reasoning_delta'; id: string; content: string }
  | { type: 'reasoning'; id: string; content: string }
  | {
      type: 'activity'
      id: string
      label: string
      detail: string
      toolArguments?: string
      toolResult?: string
      toolAuthorization?: ToolAuthorizationSource
      mcpIssue?: McpIssue
      status: 'running' | 'complete' | 'failed' | 'denied'
    }
  | { type: 'error'; message: string }

export type AgentTextDelta = Extract<AgentEvent, { type: 'delta' | 'reasoning_delta' }>

export interface AgentOutput {
  id: string
  content: string
}

export interface AgentWarning {
  pluginId: string
  message: string
  mcpIssue?: McpIssue
}

export interface AgentResult {
  content: string
  messages: AgentOutput[]
  reasoning: AgentOutput[]
  warnings: AgentWarning[]
}
