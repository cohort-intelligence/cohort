import { errorMessage } from '../../../shared/contracts'
import { ACTIVITY_STATUS } from '../../../shared/runtime-values'
import { InterruptedRun } from '../runtime/errors'
import type { HostToolRun, HostToolCollaborators } from './contracts'

export type ToolGuard = <T>(label: string, work: () => Promise<T>) => Promise<T>

export function createToolGuard(run: HostToolRun, collaborators: HostToolCollaborators): ToolGuard {
  const { operation, runId, context, signal } = run
  const guarded = <T>(label: string, work: () => Promise<T>): Promise<T> => {
    const child = (async () => {
      try {
        collaborators.checkStopped(operation)
        await collaborators.validateSource?.()
        if (signal.aborted) throw new InterruptedRun()
        const result = await work()
        collaborators.checkStopped(operation)
        if (signal.aborted) throw new InterruptedRun()
        return result
      } catch (error) {
        collaborators.activity(
          operation.projectId,
          operation.discussionId,
          runId,
          context.member.id,
          label,
          errorMessage(error),
          ACTIVITY_STATUS.denied,
        )
        await collaborators.persist()
        throw error
      }
    })()
    const tracked = child.finally(() => {
      operation.children.delete(tracked)
    })
    operation.children.set(tracked, runId)
    return tracked
  }
  return guarded
}
