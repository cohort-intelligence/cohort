import type { SessionEvent } from '@github/copilot-sdk'
import { usageOf } from '../../../../shared/usage'
import { toolActivityPreview } from '../../../tools/errors'
import type { AgentEvent } from '../../runtime/interfaces/events'
import type { CopilotRun } from './state'

export function copilotEvent(event: SessionEvent, run: CopilotRun): AgentEvent {
  switch (event.type) {
    case 'assistant.message_delta':
      return { type: 'delta', id: event.data.messageId, content: event.data.deltaContent }
    case 'assistant.message':
      return { type: 'message', id: event.data.messageId, content: event.data.content }
    case 'assistant.reasoning_delta':
      return {
        type: 'reasoning_delta',
        id: event.data.reasoningId,
        content: event.data.deltaContent,
      }
    case 'assistant.reasoning':
      return { type: 'reasoning', id: event.data.reasoningId, content: event.data.content }
    case 'tool.execution_start':
      return {
        type: 'activity',
        id: event.data.toolCallId,
        label: event.data.toolName,
        detail: '',
        toolArguments: toolActivityPreview(event.data.arguments ?? {}),
        status: 'running',
      }
    case 'tool.execution_complete': {
      const { result, error, success, toolCallId } = event.data
      const output = result?.detailedContent || result?.content
      return {
        type: 'activity',
        id: toolCallId,
        label: '',
        detail: error ? toolActivityPreview(error.message) : '',
        toolResult: output === undefined ? undefined : toolActivityPreview(output),
        status: run.denied.has(toolCallId) ? 'denied' : success ? 'complete' : 'failed',
      }
    }
    case 'assistant.usage': {
      // One event per model call. `cost` is a billing multiplier, not a currency amount.
      const usage = usageOf({
        inputTokens: event.data.inputTokens,
        outputTokens: event.data.outputTokens,
        cachedInputTokens: event.data.cacheReadTokens,
        reasoningTokens: event.data.reasoningTokens,
      })
      return usage ? { type: 'usage', usage } : { type: 'runtime_activity' }
    }
    case 'session.error':
      return { type: 'error', message: event.data.message }
    default:
      return { type: 'runtime_activity' }
  }
}
