import type { ToolPermission } from '../../../shared/tool-settings'
import type { McpIssue } from '../../../shared/conversation-plugins'

export interface McpProvider {
  id: string
  label: string
  plugin?: Pick<McpIssue, 'pluginId' | 'binding'>
  redactionSecrets?: readonly string[]
  connection:
    | {
        type: 'stdio'
        command: string
        args: string[]
        environment: Record<string, string>
        directory: string
      }
    | { type: 'http'; url: string; headers: Record<string, string> }
  permission(toolName: string): ToolPermission
}
