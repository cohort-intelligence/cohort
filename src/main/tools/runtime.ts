import type { AgentTool } from '../agents/runtime/interfaces/tools'
import { TOOL_PERMISSION } from '../../shared/tool-settings'
import type {
  ManagedTool,
  ToolExecutionContext,
  ToolHooks,
  ToolResult,
  ToolRunContext,
} from './interfaces'
import { ToolPermissions } from './permissions'
import { toolResultPreview } from './result'
import { ToolExecutable } from './tool-executable'
import { bindRedactionSecrets, withRedactionSecrets } from './redaction'
import type { ToolGrantStore } from './storage/grants'
import type { ToolResultStore } from './storage/results'
import type { SessionFileStore } from './storage/session-files'
import type { McpIssue } from '../../shared/conversation-plugins'

export class ToolRuntime {
  private readonly permissions: ToolPermissions
  private readonly executable: ToolExecutable

  constructor(
    private readonly results: ToolResultStore,
    grants: ToolGrantStore,
    hooks: ToolHooks = {},
    private readonly sessionFiles?: SessionFileStore,
  ) {
    this.permissions = new ToolPermissions(grants)
    this.executable = new ToolExecutable(results, this.permissions, hooks)
  }

  async authorize(
    tool: ManagedTool,
    args: unknown,
    run: Omit<ToolRunContext, 'activity'>,
    options?: Parameters<ToolPermissions['authorize']>[3],
  ): Promise<boolean> {
    return Boolean(await this.permissions.authorize(tool, args, run, options))
  }

  wrap(tool: ManagedTool, run: ToolRunContext): AgentTool | undefined {
    if ((run.permissions[tool.id] ?? tool.defaultPermission) === TOOL_PERMISSION.deny)
      return undefined
    return withRedactionSecrets(tool.redactionSecrets ?? [], () => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      handler: bindRedactionSecrets((args, invocation) =>
        this.execute(
          tool,
          args,
          {
            ...run,
            signal: invocation.signal
              ? AbortSignal.any([run.signal, invocation.signal])
              : run.signal,
          },
          invocation,
        ),
      ),
    }))
  }

  private async execute(
    tool: ManagedTool,
    args: unknown,
    run: ToolRunContext,
    invocation: Parameters<NonNullable<AgentTool['handler']>>[1],
  ): Promise<ToolResult> {
    let mcpIssue: McpIssue | undefined
    const context: ToolExecutionContext = {
      sessionId: run.sessionId,
      directory: run.directory,
      invocation,
      signal: run.signal,
      output: this.results.output(run.sessionId, tool.id),
      ...(this.sessionFiles
        ? { ensureScratchDirectory: () => this.sessionFiles!.ensureDirectory(run.sessionId) }
        : {}),
      reportMcpIssue: (issue) => {
        mcpIssue = issue
      },
    }
    const result = await this.executable.execute({ tool, args, run }, context)
    const activityId = `managed:${invocation.toolCallId}`
    run.activity(
      activityId,
      tool.id,
      '',
      result.status === 'success' ? 'complete' : result.status === 'denied' ? 'denied' : 'failed',
      { toolResult: toolResultPreview(result), ...(mcpIssue ? { mcpIssue } : {}) },
    )
    return result
  }
}
