import { randomUUID } from 'node:crypto'
import { createSdkMcpServer, type Options } from '@anthropic-ai/claude-agent-sdk'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { errorMessage } from '../../../../shared/contracts'
import { InterruptedRun } from '../../runtime/errors'
import type { AgentEvent } from '../../runtime/interfaces/events'
import type { AgentRequest, AgentRunOptions } from '../../runtime/interfaces/runtime'
import { isToolResult } from '../../../tools/interfaces'
import { serializeToolValue, toolActivityPreview } from '../../../tools/errors'
import { toolResultPreview } from '../../../tools/result'
import { mcpToolResult } from '../mcp-tool-result'
import { InFlightTracker, parseBridgeToolSchema } from '../tool-bridge'

export const COHORT_MCP_SERVER = 'cohort'
const PREFIX = `mcp__${COHORT_MCP_SERVER}__`

export interface ClaudeToolRun {
  request: AgentRequest
  options: AgentRunOptions
  controller: AbortController
  emit(event: AgentEvent): void
}

export function claudeTools(run: ClaudeToolRun) {
  const server = createSdkMcpServer({ name: COHORT_MCP_SERVER, version: '1.0.0' })
  const pending = new Map<string, { name: string; args: string }>()
  const names = new Set<string>()
  const inFlight = new InFlightTracker<CallToolResult>()
  let accepting = true
  const stop = () => {
    accepting = false
    pending.clear()
  }
  const track = (work: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    if (!accepting || run.controller.signal.aborted) return Promise.reject(new InterruptedRun())
    return inFlight.track(Promise.resolve().then(work))
  }
  const assertActive = () => {
    if (!accepting || run.controller.signal.aborted) throw new InterruptedRun()
  }
  const check = async () => {
    assertActive()
    await run.options.validateContext?.()
    assertActive()
    run.emit({ type: 'runtime_activity' })
    assertActive()
  }
  const allowed = (name: string) =>
    name.startsWith(PREFIX) &&
    names.has(name.slice(PREFIX.length)) &&
    run.request.access.allowedHostTools.includes(name.slice(PREFIX.length))
  const denied = (id: string, name: string, message: string) => {
    run.emit({ type: 'activity', id, label: name, detail: message, status: 'denied' })
    return { behavior: 'deny' as const, message }
  }

  for (const definition of run.request.tools) {
    const { schema } = parseBridgeToolSchema(definition, 'Claude Code')
    if (names.has(definition.name))
      throw new Error(`Duplicate Claude Code tool: ${definition.name}`)
    names.add(definition.name)
    server.instance.registerTool(
      definition.name,
      {
        description: definition.description,
        inputSchema: schema,
        _meta: { 'anthropic/alwaysLoad': true },
      },
      (args, extra): Promise<CallToolResult> =>
        track(async () => {
          const entry = [...pending].find(
            ([, value]) =>
              value.name === `${PREFIX}${definition.name}` &&
              value.args === serializeToolValue(args),
          )
          const id = entry?.[0] ?? randomUUID()
          if (entry) pending.delete(id)
          const signal = AbortSignal.any([run.controller.signal, extra.signal])
          try {
            await check()
            if (signal.aborted) throw new InterruptedRun()
            if (!allowed(`${PREFIX}${definition.name}`) || !definition.handler) {
              const reason = 'This host tool is not authorized for the active turn.'
              denied(id, definition.name, reason)
              return { isError: true, content: [{ type: 'text', text: reason }] }
            }
            const decision = run.options.authorize
              ? await run.options.authorize({
                  kind: 'custom-tool',
                  toolCallId: id,
                  toolName: definition.name,
                  toolDescription: definition.description,
                  args,
                })
              : {
                  kind: 'reject' as const,
                  feedback: 'No permission handler is configured for this Agent runtime.',
                }
            await check()
            if (signal.aborted) throw new InterruptedRun()
            if (decision.kind === 'reject') {
              const reason = decision.feedback ?? 'Permission denied. No action was executed.'
              denied(id, definition.name, reason)
              return { isError: true, content: [{ type: 'text', text: reason }] }
            }
            run.emit({
              type: 'activity',
              id,
              label: definition.name,
              detail: '',
              toolArguments: toolActivityPreview(args),
              status: 'running',
            })
            assertActive()
            if (signal.aborted) throw new InterruptedRun()
            const value = await definition.handler(args, {
              sessionId: run.request.tooling?.sessionId ?? run.request.key,
              toolCallId: id,
              toolName: definition.name,
              arguments: args,
              signal,
            })
            await check()
            if (signal.aborted) throw new InterruptedRun()
            const result = mcpToolResult(value)
            run.emit({
              type: 'activity',
              id,
              label: definition.name,
              detail: '',
              toolResult: toolResultPreview(value),
              status:
                isToolResult(value) && value.status === 'denied'
                  ? 'denied'
                  : result.isError
                    ? 'failed'
                    : 'complete',
            })
            return result
          } catch (error) {
            if (signal.aborted || error instanceof InterruptedRun) throw new InterruptedRun()
            const detail = errorMessage(error)
            run.emit({
              type: 'activity',
              id,
              label: definition.name,
              detail: toolActivityPreview(detail),
              status: 'failed',
            })
            return { isError: true, content: [{ type: 'text', text: detail }] }
          }
        }),
    )
  }

  const canUseTool: NonNullable<Options['canUseTool']> = async (name, input, context) => {
    await check()
    if (
      context.signal.aborted ||
      !allowed(name) ||
      (context.mcpServer &&
        (context.mcpServer.source !== 'sdk' || context.mcpServer.name !== COHORT_MCP_SERVER))
    )
      return denied(context.toolUseID, name, 'This operation must run through Cohort ToolRuntime.')
    if (context.matchedAskRule) {
      const decision = await run.options.authorize?.({
        kind: 'custom-tool',
        toolCallId: context.toolUseID,
        toolName: name.slice(PREFIX.length),
        args: input,
        managedApprovalRequired: true,
      })
      await check()
      if (context.signal.aborted) throw new InterruptedRun()
      if (decision?.kind !== 'approve-once')
        return denied(
          context.toolUseID,
          name,
          decision?.feedback ?? 'Managed-policy approval was not granted.',
        )
    }
    // This only admits the in-process bridge. Authorization is always repeated
    // in its handler, even when SDK MCP annotations bypass this callback.
    return { behavior: 'allow' }
  }
  const hooks: Options['hooks'] = {
    PreToolUse: [
      {
        hooks: [
          async (input) => {
            if (input.hook_event_name !== 'PreToolUse')
              throw new Error('Unexpected Claude Code hook.')
            await check()
            if (
              !allowed(input.tool_name) ||
              (input.mcp_server &&
                (input.mcp_server.source !== 'sdk' || input.mcp_server.name !== COHORT_MCP_SERVER))
            ) {
              const result = denied(
                input.tool_use_id,
                input.tool_name,
                'This operation must run through Cohort ToolRuntime.',
              )
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: result.message,
                },
              }
            }
            pending.set(input.tool_use_id, {
              name: input.tool_name,
              args: serializeToolValue(input.tool_input),
            })
            return {}
          },
        ],
      },
    ],
  }
  return {
    server,
    canUseTool,
    hooks,
    stop,
    drain: async () => {
      stop()
      // Closing an MCP transport cancels requests but does not join host handlers.
      await inFlight.drain()
    },
  }
}
