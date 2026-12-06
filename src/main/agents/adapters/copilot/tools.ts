import type { SessionConfig } from '@github/copilot-sdk'
import { InterruptedRun } from '../../runtime/errors'
import { deny, type CopilotSessionHolder } from './state'
import { isToolResult } from '../../../tools/interfaces'
import { copilotToolResult } from './tool-result'

export const CONTROL_NATIVE_TOOLS = new Set(['ask_user', 'report_intent', 'task_complete'])

export const READ_NATIVE_TOOLS = new Set([
  'view',
  'read_file',
  'grep',
  'glob',
  'ask_user',
  'report_intent',
  'task_complete',
])
export const WRITE_NATIVE_TOOLS = [
  'edit',
  'create',
  'apply_patch',
  'str_replace_editor',
  'write_file',
  'bash',
]

export function copilotTools(holder: CopilotSessionHolder): NonNullable<SessionConfig['tools']> {
  return holder.run!.request.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    handler: async (args, invocation) => {
      const run = holder.run
      if (!run || run.controller.signal.aborted) throw new InterruptedRun()
      run.emit({ type: 'runtime_activity' })
      const current = run.request.tools.find((candidate) => candidate.name === tool.name)
      if (!current?.handler || !run.request.access.allowedHostTools.includes(tool.name)) {
        const reason = 'This host tool is not authorized for the active turn.'
        deny(run, tool.name, reason, invocation.toolCallId)
        throw new Error(reason)
      }
      const result = await current.handler(args, {
        sessionId: invocation.sessionId,
        toolCallId: invocation.toolCallId,
        toolName: invocation.toolName,
        arguments: invocation.arguments,
        signal: invocation.signal
          ? AbortSignal.any([run.controller.signal, invocation.signal])
          : run.controller.signal,
      })
      if (holder.run !== run || run.controller.signal.aborted) throw new InterruptedRun()
      run.emit({ type: 'runtime_activity' })
      return isToolResult(result) ? copilotToolResult(result) : result
    },
  }))
}
