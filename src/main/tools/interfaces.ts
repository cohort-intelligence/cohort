import type { AgentEvent } from '../agents/runtime/interfaces/events'
import type { AgentTool, AgentToolInvocation } from '../agents/runtime/interfaces/tools'
import type { HumanPrompt } from '../agents/runtime/interfaces/permissions'
import type { ApprovalAnswer } from '../../shared/contracts'
import type { ToolAuthorizationSource, ToolPermission } from '../../shared/tool-settings'
import type { McpIssue } from '../../shared/conversation-plugins'

type ActivityEvent = Extract<AgentEvent, { type: 'activity' }>

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image' | 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string }
  | { type: 'resource'; resource: { uri: string; mimeType?: string; text?: string; blob?: string } }

export type ToolStatus = 'success' | 'error' | 'denied'
export type ToolAllowance = true | ToolAuthorizationSource

export interface ToolPage {
  resultId: string
  page: number
  totalPages: number
  nextPage: number | null
  truncated: boolean
}

export interface ToolResult {
  type: 'tool_result'
  status: ToolStatus
  content: ToolContent[]
  structuredContent?: unknown
  page?: ToolPage
}

export interface ManagedTool extends AgentTool {
  id: string
  provider: string
  defaultPermission: ToolPermission
  identity?: string
  pluginId?: string
  denial?(args: unknown): ToolResult | undefined
  redactionSecrets?: readonly string[]
  permissionHandledByTool?: boolean
  execute?(args: unknown, context: ToolExecutionContext): Promise<unknown>
}

export interface ToolTextOutput {
  append(text: string): Promise<void>
  finish(status: ToolStatus): Promise<ToolResult>
  discard(): Promise<void>
}

export interface ToolExecutionContext {
  sessionId: string
  directory: string
  invocation: AgentToolInvocation
  signal: AbortSignal
  output: ToolTextOutput
  ensureScratchDirectory?(): Promise<string>
  reportMcpIssue?(issue: McpIssue): void
}

export interface ToolHooks {
  before?(tool: ManagedTool, args: unknown, context: ToolExecutionContext): Promise<void>
  after?(tool: ManagedTool, result: ToolResult, context: ToolExecutionContext): Promise<void>
  onError?(tool: ManagedTool, error: unknown, context: ToolExecutionContext): Promise<void>
}

export interface ToolRunContext {
  sessionId: string
  projectId?: string
  directory: string
  signal: AbortSignal
  permissions: Record<string, ToolPermission>
  approvedCalls?: Map<string, ToolAllowance>
  approvalRequired?: Set<string>
  ask?(prompt: HumanPrompt): Promise<ApprovalAnswer>
  validateContext?(): Promise<void>
  activity(
    id: string,
    label: string,
    detail: string,
    status: ActivityEvent['status'],
    preview?: Pick<
      ActivityEvent,
      'toolArguments' | 'toolResult' | 'toolAuthorization' | 'mcpIssue'
    >,
  ): void
}

export function isToolResult(value: unknown): value is ToolResult {
  if (
    !record(value) ||
    value.type !== 'tool_result' ||
    (value.status !== 'success' && value.status !== 'error' && value.status !== 'denied') ||
    !Array.isArray(value.content) ||
    !value.content.every(toolContent)
  )
    return false
  if (value.page === undefined) return true
  const page = value.page
  return (
    record(page) &&
    typeof page.resultId === 'string' &&
    typeof page.page === 'number' &&
    Number.isInteger(page.page) &&
    page.page > 0 &&
    typeof page.totalPages === 'number' &&
    Number.isInteger(page.totalPages) &&
    page.totalPages >= page.page &&
    (page.nextPage === null ||
      (typeof page.nextPage === 'number' &&
        Number.isInteger(page.nextPage) &&
        page.nextPage > page.page &&
        page.nextPage <= page.totalPages)) &&
    typeof page.truncated === 'boolean'
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toolContent(value: unknown): value is ToolContent {
  if (!record(value)) return false
  switch (value.type) {
    case 'text':
      return typeof value.text === 'string'
    case 'image':
    case 'audio':
      return typeof value.data === 'string' && typeof value.mimeType === 'string'
    case 'resource_link':
      return (
        typeof value.uri === 'string' &&
        typeof value.name === 'string' &&
        (value.mimeType === undefined || typeof value.mimeType === 'string')
      )
    case 'resource': {
      const resource = value.resource
      return (
        record(resource) &&
        typeof resource.uri === 'string' &&
        ['mimeType', 'text', 'blob'].every(
          (key) => resource[key] === undefined || typeof resource[key] === 'string',
        )
      )
    }
    default:
      return false
  }
}
