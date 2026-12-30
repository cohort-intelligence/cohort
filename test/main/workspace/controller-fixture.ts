import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'
import { type WorkspaceSnapshot } from '../../../src/shared/contracts'
import { defaultTeam } from '../../../src/shared/team'
import type {
  Harness,
  HarnessTools,
  RunCallbacks,
  RunContext,
} from '../../../src/main/agents/interfaces/invocation'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'

export type Behavior = (
  context: RunContext,
  prompt: string,
  tools: HarnessTools,
  callbacks: RunCallbacks,
) => Promise<void>

export class FakeHarness implements Harness {
  resetAccount = vi.fn(async () => {})
  calls: { context: RunContext; prompt: string; tools: HarnessTools; callbacks: RunCallbacks }[] =
    []
  aborts: string[] = []
  abortBehavior: () => Promise<void> = async () => {}
  stopped = false
  stopBehavior: () => Promise<void> = async () => {}
  connectionError: Error | null = null
  models: WorkspaceSnapshot['connection']['models'] = [{ id: 'test-model', name: 'Test' }]
  behavior: Behavior = async (context, _prompt, _tools, callbacks) => {
    const content = `Response in ${context.key}`
    callbacks.event({ type: 'delta', id: 'native-message', content: 'partial' })
    callbacks.event({ type: 'message', id: 'native-message', content })
  }

  async connect(): Promise<WorkspaceSnapshot['connection']> {
    if (this.connectionError) throw this.connectionError
    return {
      status: 'ready',
      authenticated: true,
      error: null,
      models: this.models,
    }
  }

  async run(
    context: RunContext,
    prompt: string,
    tools: HarnessTools,
    callbacks: RunCallbacks,
  ): Promise<void> {
    this.calls.push({ context, prompt, tools, callbacks })
    await this.behavior(context, prompt, tools, callbacks)
  }

  async abort(key: string): Promise<void> {
    this.aborts.push(key)
    await this.abortBehavior()
  }
  async stop(): Promise<void> {
    await this.stopBehavior()
    this.stopped = true
  }
}

export async function invoke(tools: HarnessTools, name: string, args: unknown): Promise<unknown> {
  const tool = tools.find((tool) => tool.name === name)
  if (!tool?.handler) throw new Error(`Missing tool ${name}`)
  return tool.handler(args, {
    sessionId: 'fixture',
    toolCallId: 'fixture-call',
    toolName: name,
    arguments: args,
  })
}

export async function saveTemplate(controller: WorkspaceController, name: string, prompt: string) {
  const id = randomUUID()
  await controller.command({
    type: 'save-agent-template',
    template: { id, revision: 0, name, description: '', prompt, plugins: [] },
  })
  return { templateId: id, revision: 1 }
}

export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export const controllers: WorkspaceController[] = []

afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.restoreAllMocks()
})

export function configuredTeam() {
  const team = defaultTeam()
  team.members.push(
    {
      id: 'implementer',
      name: 'Fixture implementer',
      prompt: 'Implement the focused assignment in the selected workspace.',
      model: null,
      plugins: [],
    },
    {
      id: 'reviewer',
      name: 'Fixture reviewer',
      prompt: 'Independently inspect project_diff and run actual checks when requested.',
      model: null,
      plugins: [],
    },
  )
  return team
}

export async function fixture(configureMembers = true) {
  const root = await makeRepository()
  const directory = join(await temporaryDirectory(), 'app-data')
  const harness = new FakeHarness()
  const controller = new WorkspaceController(directory, harness)
  controllers.push(controller)
  await controller.initialize()
  const opened = await controller.openProject(root)
  const projectId = opened.activeProjectId!
  if (configureMembers) {
    await controller.command({ type: 'save-team', projectId, team: configuredTeam() })
  }
  const snapshot = await controller.command({
    type: 'create-discussion',
    projectId,
    title: 'Feature discussion',
  })
  const discussionId = snapshot.discussions[0]!.id
  return { root, directory, harness, controller, projectId, discussionId }
}

export async function idle(controller: WorkspaceController): Promise<void> {
  await vi.waitFor(() => expect(controller.hasActiveWork()).toBe(false), {
    timeout: 100_000,
    interval: 20,
  })
}

export async function personalFixture() {
  const directory = join(await temporaryDirectory(), 'app-data')
  const harness = new FakeHarness()
  const controller = new WorkspaceController(directory, harness)
  controllers.push(controller)
  const snapshot = await controller.initialize()
  return { directory, harness, controller, snapshot }
}

export async function sourceStatus(root: string): Promise<string> {
  return testGit(root, 'status', '--porcelain', '--', '.')
}

export async function approval(controller: WorkspaceController) {
  await vi.waitFor(() => expect(controller.snapshot().approvals.length).toBeGreaterThan(0), {
    timeout: 20_000,
    interval: 20,
  })
  return controller.snapshot().approvals[0]!
}
