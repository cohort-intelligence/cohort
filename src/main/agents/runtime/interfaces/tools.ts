export interface AgentToolInvocation {
  sessionId: string
  toolCallId: string
  toolName: string
  arguments: unknown
  signal?: AbortSignal
}

export interface AgentTool {
  name: string
  description?: string
  parameters?: Record<string, unknown>
  handler?: (args: unknown, invocation: AgentToolInvocation) => unknown | Promise<unknown>
}
