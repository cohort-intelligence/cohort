import { setTimeout as delay } from 'node:timers/promises'
import type { Harness } from '../../src/main/agents/interfaces/invocation'
import { WorkspaceController } from '../../src/main/workspace/workspace-controller'
import type { Approval } from '../../src/shared/contracts'
import { summarizeUsage } from '../../src/shared/usage'
import type { Outcome, TaskResult } from './report'
import { schemeChoices, schemeTeam, type Scheme, type SchemeModels } from './schemes'
import type { EvalTask } from './tasks'
import { prepareWorkspace, removeWorkspace, verifyWorkspace } from './workspace'

export interface DriverOptions {
  /** A scripted runtime for tests. Without it the real runtime and native accounts are used. */
  harness?: Harness
  /** How long one task may run before its discussion is stopped. */
  timeoutMs?: number
  /** Keep the temporary project and application data for inspection. */
  keep?: boolean
  log?(message: string): void
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000
const STOP_TIMEOUT_MS = 60_000
const POLL_MS = 50
const UNATTENDED_ANSWER =
  'No person is available during this evaluation. Use your best judgement and continue.'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Runs one task under one scheme through the application's own controller, so
 * delegation, tools, approvals and usage accounting are the real ones. The
 * discussion works in a temporary copy of the fixture with Allow all enabled;
 * questions and remaining permission requests are answered automatically.
 */
export async function runTask(
  task: EvalTask,
  scheme: Scheme,
  models: SchemeModels,
  options: DriverOptions = {},
): Promise<TaskResult> {
  const team = schemeTeam(scheme, models)
  const workspace = await prepareWorkspace(task)
  const controller = new WorkspaceController(workspace.data, options.harness)
  let discussionId: string | undefined
  let failure: string | null = null
  let timedOut = false
  let answeredPrompts = 0
  let startedAt = Date.now()
  let durationMs = 0
  const attempts = new Map<string, number>()

  const answer = async (approval: Approval): Promise<void> => {
    const tries = attempts.get(approval.id) ?? 0
    if (tries >= 3) return
    attempts.set(approval.id, tries + 1)
    const question = approval.kind === 'question'
    try {
      await controller.command({
        type: 'respond',
        approvalId: approval.id,
        approved: true,
        answer: !question
          ? ''
          : approval.allowFreeform || !approval.choices.length
            ? UNATTENDED_ANSWER
            : approval.choices[0]!,
      })
      answeredPrompts += 1
    } catch {
      // The request may already be settled; a still-pending one is retried on the next poll.
    }
  }

  const idle = (): boolean =>
    !controller.hasActiveWork() &&
    controller.snapshot().discussions.find((item) => item.id === discussionId)?.status === 'idle'

  const settle = async (deadline: number): Promise<boolean> => {
    while (!idle()) {
      if (Date.now() >= deadline) return false
      for (const approval of controller.snapshot().approvals ?? [])
        if (approval.discussionId === discussionId) await answer(approval)
      await delay(POLL_MS)
    }
    return true
  }

  try {
    try {
      await controller.initialize()
      const projectId = (await controller.openProject(workspace.project)).activeProjectId
      if (!projectId) throw new Error('The evaluation project did not open.')
      if (
        !options.harness &&
        schemeChoices(scheme, models).some((choice) => choice.provider === 'copilot')
      )
        await controller.connect()
      await controller.command({ type: 'save-team', projectId, team })
      const known = new Set(controller.snapshot().discussions.map((item) => item.id))
      const created = await controller.command({
        type: 'create-discussion',
        projectId,
        title: task.id,
      })
      discussionId = created.discussions.find(
        (item) => item.projectId === projectId && !known.has(item.id),
      )?.id
      if (!discussionId) throw new Error('The evaluation discussion was not created.')
      await controller.command({ type: 'set-tool-mode', discussionId, mode: 'allow_all' })
      startedAt = Date.now()
      await controller.command({ type: 'send', discussionId, content: task.prompt })
      if (!(await settle(startedAt + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS)))) {
        timedOut = true
        options.log?.(`${scheme} / ${task.id}: time limit reached, stopping the discussion`)
        await controller.command({ type: 'stop-discussion', discussionId })
        if (!(await settle(Date.now() + STOP_TIMEOUT_MS)))
          failure = 'The discussion did not stop after its time limit.'
      }
    } catch (error) {
      failure = message(error)
    }
    durationMs = Date.now() - startedAt

    const snapshot = controller.snapshot()
    const discussion = snapshot.discussions.find((item) => item.id === discussionId)
    const executions = snapshot.executions.filter(
      (execution) => execution.discussionId === discussionId && execution.completedAt !== null,
    )
    failure ??=
      discussion?.error ??
      executions.find((execution) => execution.parentRunId === null && execution.error)?.error ??
      null
    const usage = discussionId ? summarizeUsage(snapshot.executions, discussionId) : null

    await controller.shutdown()
    const verification = await verifyWorkspace(task, workspace.project)
    const outcome: Outcome = timedOut
      ? 'timeout'
      : failure
        ? 'error'
        : verification.passed
          ? 'passed'
          : 'failed'
    return {
      taskId: task.id,
      kind: task.kind,
      scheme,
      outcome,
      verified: verification.passed,
      error: failure,
      durationMs,
      runs: usage?.runs ?? 0,
      delegatedRuns: executions.filter((execution) => execution.parentRunId !== null).length,
      measuredRuns: usage?.measuredRuns ?? 0,
      usage: usage?.usage ?? null,
      members: usage?.members ?? [],
      answeredPrompts,
      verification: verification.output,
    }
  } finally {
    await controller.shutdown()
    if (options.keep) options.log?.(`${scheme} / ${task.id}: kept ${workspace.root}`)
    else
      await removeWorkspace(workspace.root).catch((error: unknown) =>
        options.log?.(`Could not remove ${workspace.root}: ${message(error)}`),
      )
  }
}
