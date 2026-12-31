import { InterruptedRun } from '../agents/runtime/errors'
import { Executable } from '../execution/executable'
import { errorMessage } from '../../shared/contracts'
import { ToolFailure, redactToolText, toolActivityPreview, toolError } from './errors'
import type {
  ManagedTool,
  ToolExecutionContext,
  ToolHooks,
  ToolResult,
  ToolRunContext,
} from './interfaces'
import type { ToolPermissions } from './permissions'
import { toolResult } from './result'
import type { ToolResultStore } from './storage/results'
import { HOST_TOOL } from '../../shared/host-tool-names'

interface ToolInput {
  tool: ManagedTool
  args: unknown
  run: ToolRunContext
}

export class ToolExecutable extends Executable<ToolInput, ToolResult, ToolExecutionContext> {
  constructor(
    private readonly results: ToolResultStore,
    private readonly permissions: ToolPermissions,
    private readonly toolHooks: ToolHooks,
  ) {
    super()
  }

  private async check(run: ToolRunContext): Promise<void> {
    if (run.signal.aborted) throw new InterruptedRun()
    await run.validateContext?.()
    if (run.signal.aborted) throw new InterruptedRun()
  }

  protected preExecute({ run }: ToolInput): Promise<void> {
    return this.check(run)
  }

  protected async executeCore(
    { tool, args, run }: ToolInput,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const denied = tool.denial?.(args)
    if (denied) return denied
    const invocation = context.invocation
    const authorization = tool.permissionHandledByTool
      ? true
      : await this.permissions.authorize(tool, args, run, {
          required: run.approvalRequired?.has(tool.id),
          toolCallId: invocation.toolCallId,
        })
    const revoked = tool.denial?.(args)
    if (revoked) return revoked
    let result: ToolResult
    if (!authorization) {
      result = {
        type: 'tool_result',
        status: 'denied',
        content: [
          { type: 'text', text: `Permission denied for ${tool.id}. No action was executed.` },
        ],
      }
    } else {
      await this.check(run)
      // Tool hooks run after authorization, not at the generic execution entry.
      await this.toolHooks.before?.(tool, args, context)
      await this.check(run)
      run.activity(`managed:${invocation.toolCallId}`, tool.id, '', 'running', {
        toolArguments:
          tool.name === HOST_TOOL.proposePluginSetup
            ? '(Review in the setup card.)'
            : toolActivityPreview(args ?? {}),
        ...(typeof authorization === 'string' ? { toolAuthorization: authorization } : {}),
      })
      const unavailable = tool.denial?.(args)
      if (unavailable) return unavailable
      const value = tool.execute
        ? await tool.execute(args, context)
        : tool.handler
          ? await tool.handler(args, { ...invocation, signal: run.signal })
          : (() => {
              throw new ToolFailure(`Tool ${tool.id} has no handler.`, 'TOOL_HANDLER_MISSING')
            })()
      await this.check(run)
      result = await toolResult(value, this.results, run.sessionId, tool.id)
    }
    await this.check(run)
    return result
  }

  protected async postExecute(
    { tool, run }: ToolInput,
    result: ToolResult,
    context: ToolExecutionContext,
  ): Promise<void> {
    await this.toolHooks.after?.(tool, result, context)
    await this.check(run)
  }

  protected async handleError(
    error: unknown,
    { tool, run }: ToolInput,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    if (run.signal.aborted || error instanceof InterruptedRun) {
      await context.output.discard()
      throw new InterruptedRun()
    }
    try {
      await this.toolHooks.onError?.(tool, error, context)
    } catch (hookError) {
      error = new Error(
        `Tool failed: ${toolError(error)
          .content.map((part) => (part.type === 'text' ? part.text : ''))
          .join('')}\nError hook failed: ${toolError(hookError)
          .content.map((part) => (part.type === 'text' ? part.text : ''))
          .join('')}`,
      )
    }
    await context.output.discard()
    try {
      return await toolResult(toolError(error), this.results, run.sessionId, tool.id)
    } catch (storageError) {
      const detail = redactToolText(
        `Tool output could not be saved: ${errorMessage(storageError)}\nOriginal tool failure: ${errorMessage(error)}`,
      )
      return {
        type: 'tool_result',
        status: 'error',
        content: [
          {
            type: 'text',
            text:
              detail.length > 4_000
                ? `${detail.slice(0, 4_000)}\nDiagnostic truncated because output storage is unavailable.`
                : detail,
          },
        ],
      }
    }
  }
}
