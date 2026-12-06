import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeRepository, temporaryDirectory } from '../../support/project'
import type { WorkspaceSnapshot } from '../../../src/shared/contracts'
import type { Harness } from '../../../src/main/agents/interfaces/invocation'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
})

function runtime(): Harness {
  const connection: WorkspaceSnapshot['connection'] = {
    status: 'ready',
    authenticated: true,
    error: null,
    models: [],
  }
  return {
    resetAccount: async () => {},
    connect: async () => connection,
    run: async (_context, _prompt, _tools, callbacks) => {
      const answer = await callbacks.ask({
        title: 'Run project command',
        detail: 'npm run check',
      })
      callbacks.event({
        type: 'message',
        id: 'response',
        content: answer.approved ? 'Permission received.' : 'Permission not granted.',
      })
    },
    abort: async () => {},
    stop: async () => {},
  }
}

describe('persisted approval decisions', () => {
  it.each([
    { action: 'allow', label: 'Allowed: Run project command', status: 'complete' },
    { action: 'deny', label: 'Denied: Run project command', status: 'denied' },
    { action: 'stop', label: 'Cancelled: Run project command', status: 'denied' },
  ])(
    'retains $action history with its exact origin after reload',
    async ({ action, label, status }) => {
      const directory = join(await temporaryDirectory(), 'app-data')
      const controller = new WorkspaceController(directory, runtime())
      controllers.push(controller)
      await controller.initialize()
      const opened = await controller.openProject(await makeRepository())
      const projectId = opened.activeProjectId!
      const created = await controller.command({
        type: 'create-discussion',
        projectId,
        title: 'Approval history',
      })
      const discussionId = created.discussions[0]!.id
      await controller.command({ type: 'send', discussionId, content: 'Ask for permission.' })
      await vi.waitFor(() => expect(controller.snapshot().approvals).toHaveLength(1), {
        timeout: 10_000,
      })
      const approval = controller.snapshot().approvals[0]!
      expect(approval.runId).toBeTypeOf('string')
      if (action === 'stop') {
        await controller.command({ type: 'stop-discussion', discussionId })
      } else {
        await controller.command({
          type: 'respond',
          approvalId: approval.id,
          approved: action === 'allow',
          answer: '',
        })
      }
      await vi.waitFor(() => expect(controller.snapshot().agentRuns).toHaveLength(0), {
        timeout: 10_000,
      })
      const history = controller
        .snapshot()
        .activities.filter((activity) => activity.kind === 'approval')
      expect(history).toMatchObject([
        {
          projectId,
          discussionId,
          runId: approval.runId,
          memberId: approval.memberId,
          kind: 'approval',
          label,
          status,
          detail: expect.stringContaining('npm run check'),
        },
      ])
      await controller.shutdown()

      const restored = new WorkspaceController(directory, runtime())
      controllers.push(restored)
      const loaded = await restored.initialize()
      expect(loaded.approvals).toEqual([])
      expect(loaded.activities.filter((activity) => activity.kind === 'approval')).toEqual(history)
    },
  )
})
