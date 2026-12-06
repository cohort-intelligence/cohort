import type { SessionConfig } from '@github/copilot-sdk'
import { errorMessage } from '../../../../shared/contracts'
import { InterruptedRun } from '../../runtime/errors'
import type { AgentPermissionDecision } from '../../runtime/interfaces/permissions'
import { copilotPermission } from './permissions'
import { deny, type CopilotSessionHolder } from './state'
import { checkToolPaths } from './tool-paths'
import { CONTROL_NATIVE_TOOLS, READ_NATIVE_TOOLS } from './tools'

export function copilotCallbacks(
  holder: CopilotSessionHolder,
): Pick<SessionConfig, 'hooks' | 'onPermissionRequest' | 'onUserInputRequest'> {
  return {
    hooks: {
      onPreToolUse: async (input) => {
        const name = input.toolName.replace(/^(builtin:|custom:)/, '')
        const run = holder.run
        if (!run)
          return {
            permissionDecision: 'deny',
            permissionDecisionReason: 'No active turn owns this operation.',
          }
        try {
          if (run.controller.signal.aborted) throw new InterruptedRun()
          await run.options.validateContext?.()
          run.emit({ type: 'runtime_activity' })
          const hostTool =
            !input.toolName.startsWith('builtin:') &&
            run.request.tools.some((tool) => tool.name === name)
          if (run.request.access.managedTools && !hostTool && !CONTROL_NATIVE_TOOLS.has(name))
            throw new Error('This operation must run through ToolRuntime.')
          if (run.request.access.readOnly && !READ_NATIVE_TOOLS.has(name) && !hostTool)
            throw new Error('This discussion is read-only.')
          if (hostTool && !run.request.access.allowedHostTools.includes(name))
            throw new Error('This host tool is not authorized for this Agent and purpose.')
          if (!hostTool && !run.request.access.managedTools)
            await checkToolPaths(run.request.directory, input.toolArgs, name)
          if (holder.run !== run || run.controller.signal.aborted) throw new InterruptedRun()
          run.emit({ type: 'runtime_activity' })
          // Managed-policy approval must still reach the SDK permission callback.
          return {}
        } catch (error) {
          const reason = errorMessage(error)
          deny(run, input.toolName, reason)
          return { permissionDecision: 'deny', permissionDecisionReason: reason }
        }
      },
    },
    onPermissionRequest: async (request) => {
      const run = holder.run
      if (!run) return { kind: 'reject', feedback: 'No active turn owns this permission request.' }
      let result: AgentPermissionDecision
      try {
        if (run.controller.signal.aborted) throw new InterruptedRun()
        await run.options.validateContext?.()
        run.emit({ type: 'runtime_activity' })
        result = run.options.authorize
          ? await run.options.authorize(copilotPermission(request))
          : {
              kind: 'reject',
              feedback: 'No permission handler is configured for this Agent runtime.',
            }
        await run.options.validateContext?.()
        if (holder.run !== run || run.controller.signal.aborted) throw new InterruptedRun()
        run.emit({ type: 'runtime_activity' })
      } catch (error) {
        result = { kind: 'reject', feedback: errorMessage(error) }
      }
      if (result.kind === 'reject')
        deny(
          run,
          `${request.kind} permission`,
          result.feedback ?? 'Permission denied.',
          request.toolCallId,
        )
      return result
    },
    onUserInputRequest: async (request) => {
      const run = holder.run
      if (!run || run.controller.signal.aborted) throw new InterruptedRun()
      await run.options.validateContext?.()
      if (!run.options.ask)
        throw new Error('No user-input handler is configured for this Agent runtime.')
      const answer = await run.options.ask({
        title: request.question,
        detail: '',
        choices: request.choices,
        allowFreeform: request.allowFreeform,
      })
      if (holder.run !== run || run.controller.signal.aborted) throw new InterruptedRun()
      return {
        answer: answer.approved ? answer.answer : 'The user declined. Stop and report the blocker.',
        wasFreeform: !request.choices?.includes(answer.answer),
      }
    },
  }
}
