import { z } from 'zod'
import { errorMessage } from '../../../../shared/contracts'
import { redactToolText, serializeToolValue } from '../../../tools/errors'
import { untilAborted } from '../../runtime/cancellation'
import { InterruptedRun } from '../../runtime/errors'
import type { AgentRequest, AgentRunOptions } from '../../runtime/interfaces/runtime'
import { mcpToolResult } from '../mcp-tool-result'
import { InFlightTracker, parseBridgeToolSchema } from '../tool-bridge'
import type { CursorCall, CursorTool, CursorToolResult } from './protocol'

function failure(text: string): CursorToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

function result(value: unknown): CursorToolResult {
  const converted = mcpToolResult(value)
  const content = converted.content.map((part) =>
    part.type === 'text' || part.type === 'image'
      ? part
      : { type: 'text' as const, text: serializeToolValue(part) },
  )
  if (Buffer.byteLength(JSON.stringify(content)) > 40_000)
    return failure('This tool result exceeds the Cursor limit. Request a smaller page or range.')
  return { isError: converted.isError === true, content }
}

export function cursorTools(request: AgentRequest, options: AgentRunOptions, signal: AbortSignal) {
  if (request.plugins.length) throw new Error('Cursor requires cohort-managed Plugins.')
  const available =
    request.tooling?.enabled === false
      ? []
      : request.tools.filter((tool) => request.access.allowedHostTools.includes(tool.name))
  if (available.length && !request.access.managedTools)
    throw new Error('Cursor requires cohort-managed tools.')
  const definitions = new Map(
    available.map((tool) => {
      if (!tool.handler) throw new Error('Missing Cursor tool handler.')
      return [tool.name, { handler: tool.handler, ...parseBridgeToolSchema(tool, 'Cursor') }]
    }),
  )
  if (definitions.size !== available.length) throw new Error('Duplicate Cursor tool name.')
  const tools: CursorTool[] = available.map(({ name, description }) => ({
    name,
    description,
    inputSchema: z.record(z.string(), z.json()).parse(definitions.get(name)!.inputSchema),
  }))
  const seen = new Set<string>()
  const pending = new InFlightTracker<CursorToolResult>()
  return {
    tools,
    call({ id, name, args }: CursorCall): Promise<CursorToolResult> {
      if (signal.aborted) throw new InterruptedRun()
      if (seen.has(id) || seen.size >= 1000 || pending.size >= 32)
        throw new Error('Repeated or excessive Cursor tool calls.')
      seen.add(id)
      const tool = definitions.get(name)
      if (!tool) return Promise.resolve(failure('This tool is unavailable.'))
      const parsed = tool.schema.safeParse(args)
      if (!parsed.success) return Promise.resolve(failure('Invalid arguments for this tool.'))
      const execute = async () => {
        try {
          await untilAborted(() => options.validateContext?.(), signal)
          const decision = await untilAborted(
            () =>
              options.authorize?.({
                kind: 'custom-tool',
                toolCallId: id,
                toolName: name,
                args: parsed.data,
              }),
            signal,
          )
          if (decision?.kind !== 'approve-once') return failure('Permission denied by cohort.')
          await untilAborted(() => options.validateContext?.(), signal)
          if (signal.aborted) throw new InterruptedRun()
          options.onEvent?.({ type: 'runtime_activity' })
          const output = await tool.handler(parsed.data, {
            sessionId: request.tooling?.sessionId ?? request.key,
            toolCallId: id,
            toolName: name,
            arguments: parsed.data,
            signal,
          })
          await untilAborted(() => options.validateContext?.(), signal)
          return result(output)
        } catch (error) {
          if (signal.aborted || error instanceof InterruptedRun) throw new InterruptedRun()
          return failure(redactToolText(errorMessage(error)).slice(0, 2048))
        }
      }
      return pending.track(execute())
    },
    drain: () => pending.drain(),
  }
}
