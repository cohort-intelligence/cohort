import { createHash } from 'node:crypto'
import { z } from 'zod'
import { errorMessage } from '../../../../shared/contracts'
import { InterruptedRun } from '../../runtime/errors'
import type { AgentEvent } from '../../runtime/interfaces/events'
import type { AgentRequest, AgentRunOptions } from '../../runtime/interfaces/runtime'
import { isToolResult } from '../../../tools/interfaces'
import { serializeToolValue, toolActivityPreview } from '../../../tools/errors'
import { toolResultPreview } from '../../../tools/result'
import { InFlightTracker, parseBridgeToolSchema } from '../tool-bridge'

export interface CodexToolResult {
  success: boolean
  contentItems: (
    | { type: 'inputText'; text: string }
    | { type: 'inputImage'; imageUrl: string }
    | { type: 'inputAudio'; audioUrl: string }
  )[]
}
interface CodexToolRun {
  request: AgentRequest
  options: AgentRunOptions
  controller: AbortController
  emit(event: AgentEvent): void
}
export const CODEX_HOST_TOOL_PREFIX = 'cohort_'
const MAX_TOOL_ALIAS_BODY_LENGTH = 64 - CODEX_HOST_TOOL_PREFIX.length
const TOOL_ALIAS_HASH_LENGTH = 8

const callSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  callId: z.string().min(1).max(256),
  namespace: z.null(),
  tool: z.string(),
  arguments: z.unknown(),
})

export function codexTools(run: CodexToolRun) {
  const definitions = new Map(
    run.request.tools.map((tool) => {
      const { schema, inputSchema } = parseBridgeToolSchema(tool, 'Codex')
      let alias = `${CODEX_HOST_TOOL_PREFIX}${tool.name}`
      if (tool.name.length > MAX_TOOL_ALIAS_BODY_LENGTH) {
        const head = tool.name.slice(0, MAX_TOOL_ALIAS_BODY_LENGTH - TOOL_ALIAS_HASH_LENGTH - 1)
        const hash = createHash('sha256')
          .update(tool.name)
          .digest('hex')
          .slice(0, TOOL_ALIAS_HASH_LENGTH)
        alias = `${CODEX_HOST_TOOL_PREFIX}${head}_${hash}`
      }
      return [alias, { tool, schema, inputSchema }] as const
    }),
  )
  if (definitions.size !== run.request.tools.length) throw new Error('Duplicate Codex host tool.')
  const dynamicTools = [...definitions].map(([name, { tool, inputSchema }]) => ({
    type: 'function' as const,
    name,
    description: tool.description ?? tool.name,
    inputSchema,
  }))
  const calls = new Set<string>()
  const inFlight = new InFlightTracker<CodexToolResult>()
  let accepting = true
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
  const denied = (id: string, name: string, reason: string): CodexToolResult => {
    run.emit({ type: 'activity', id, label: name, detail: reason, status: 'denied' })
    return { success: false, contentItems: [{ type: 'inputText', text: reason }] }
  }
  return {
    dynamicTools,
    call(params: unknown, threadId: string, turnId: string): Promise<CodexToolResult> {
      assertActive()
      const call = callSchema.parse(params)
      if (call.threadId !== threadId || call.turnId !== turnId)
        throw new Error('Codex requested a tool outside the active turn.')
      if (calls.has(call.callId))
        return Promise.resolve(
          denied(call.callId, call.tool, 'Repeated tool call ID. No action was executed.'),
        )
      if (calls.size >= 1000 || inFlight.size >= 32)
        throw new Error('Codex exceeded the host tool call limit.')
      calls.add(call.callId)
      const definition = definitions.get(call.tool)
      if (
        !definition ||
        !run.request.access.allowedHostTools.includes(definition.tool.name) ||
        !definition.tool.handler
      )
        return Promise.resolve(
          denied(call.callId, call.tool, 'This operation must run through Cohort ToolRuntime.'),
        )
      const { tool, schema } = definition
      const task = Promise.resolve().then(async (): Promise<CodexToolResult> => {
        try {
          await check()
          const args = schema.parse(call.arguments)
          const decision = run.options.authorize
            ? await run.options.authorize({
                kind: 'custom-tool',
                toolCallId: call.callId,
                toolName: tool.name,
                toolDescription: tool.description,
                args,
              })
            : {
                kind: 'reject' as const,
                feedback: 'No permission handler is configured for this Agent runtime.',
              }
          await check()
          if (decision.kind === 'reject')
            return denied(
              call.callId,
              tool.name,
              decision.feedback ?? 'Permission denied. No action was executed.',
            )
          run.emit({
            type: 'activity',
            id: call.callId,
            label: tool.name,
            detail: '',
            toolArguments: toolActivityPreview(args),
            status: 'running',
          })
          assertActive()
          const value = await tool.handler!(args, {
            sessionId: run.request.tooling?.sessionId ?? run.request.key,
            toolCallId: call.callId,
            toolName: tool.name,
            arguments: args,
            signal: run.controller.signal,
          })
          await check()
          const result = codexToolResult(value)
          run.emit({
            type: 'activity',
            id: call.callId,
            label: tool.name,
            detail: '',
            toolResult: toolResultPreview(value),
            status:
              isToolResult(value) && value.status === 'denied'
                ? 'denied'
                : result.success
                  ? 'complete'
                  : 'failed',
          })
          return result
        } catch (error) {
          if (run.controller.signal.aborted || error instanceof InterruptedRun)
            throw new InterruptedRun()
          const detail = errorMessage(error)
          run.emit({
            type: 'activity',
            id: call.callId,
            label: tool.name,
            detail: toolActivityPreview(detail),
            status: 'failed',
          })
          return { success: false, contentItems: [{ type: 'inputText', text: detail }] }
        }
      })
      return inFlight.track(task)
    },
    stop() {
      accepting = false
    },
    async drain() {
      accepting = false
      await inFlight.drain()
    },
  }
}

export function codexToolResult(value: unknown): CodexToolResult {
  if (!isToolResult(value))
    return { success: true, contentItems: [{ type: 'inputText', text: serializeToolValue(value) }] }
  const contentItems: CodexToolResult['contentItems'] = value.content.map((part) => {
    switch (part.type) {
      case 'text':
        return { type: 'inputText', text: part.text }
      case 'image':
        return { type: 'inputImage', imageUrl: `data:${part.mimeType};base64,${part.data}` }
      case 'audio':
        return { type: 'inputAudio', audioUrl: `data:${part.mimeType};base64,${part.data}` }
      default:
        return { type: 'inputText', text: serializeToolValue(part) }
    }
  })
  if (value.page)
    contentItems.push({
      type: 'inputText',
      text: `Tool result ${value.page.resultId}: page ${value.page.page}/${value.page.totalPages}. ${value.page.nextPage ? `Continue with ${CODEX_HOST_TOOL_PREFIX}read_tool_result({ resultId: "${value.page.resultId}", page: ${value.page.nextPage} }).` : 'Last page.'}${value.page.truncated ? ' Output is incomplete because a storage/output limit was reached.' : ''}`,
    })
  if (value.structuredContent !== undefined)
    contentItems.push({
      type: 'inputText',
      text: `Structured result:\n${serializeToolValue(value.structuredContent)}`,
    })
  return { success: value.status === 'success', contentItems }
}
