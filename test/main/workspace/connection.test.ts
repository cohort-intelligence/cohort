import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { snapshotSchema, type WorkspaceSnapshot } from '../../../src/shared/contracts'
import { defaultTeam } from '../../../src/shared/team'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { FakeHarness, deferred, controllers } from './controller-fixture'

describe('WorkspaceController connection metadata', () => {
  it('shares startup and manual connection requests and drains them before stopping the runtime', async () => {
    const harness = new FakeHarness()
    const controller = new WorkspaceController(await temporaryDirectory(), harness)
    controllers.push(controller)
    await controller.initialize()
    const gate = deferred()
    const connect = vi.spyOn(harness, 'connect').mockImplementation(async () => {
      await gate.promise
      return { status: 'ready', authenticated: true, error: null, models: harness.models }
    })
    const stop = vi.spyOn(harness, 'stop')
    const automatic = controller.connect()
    let shutdown: Promise<void> | undefined
    try {
      const manual = controller.connect()
      expect(manual).toBe(automatic)
      expect(connect).toHaveBeenCalledOnce()
      expect(controller.snapshot().connection.status).toBe('connecting')
      expect(controller.hasActiveWork()).toBe(false)
      shutdown = controller.shutdown()
      expect(stop).not.toHaveBeenCalled()
    } finally {
      gate.resolve()
    }
    await automatic
    await shutdown
    expect(stop).toHaveBeenCalledOnce()
    expect(controller.snapshot().connection.status).toBe('disconnected')
  })

  it('rejects discovery-only none in Team saves even when the connected model advertises it', async () => {
    const harness = new FakeHarness()
    harness.models = [
      {
        id: 'test-model',
        name: 'Test',
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultReasoningEffort: 'none',
      },
    ]
    const controller = new WorkspaceController(await temporaryDirectory(), harness)
    controllers.push(controller)
    await controller.initialize()
    await controller.connect()
    const team = defaultTeam()
    team.members[0]!.model = 'test-model'
    Reflect.set(team.members[0]!, 'reasoningEffort', 'none')
    expect(() => controller.command({ type: 'save-team', projectId: 'project', team })).toThrow(
      /Invalid option/,
    )
    expect(snapshotSchema.parse(controller.snapshot()).connection.models).toEqual(harness.models)
    expect(harness.calls).toEqual([])
  })

  it.each([
    [
      'unknown effort',
      {
        models: [{ id: 'test-model', name: 'Test', supportedReasoningEfforts: ['future-effort'] }],
      },
    ],
    ['malformed model', { models: [{ id: 'test-model', name: 42 }] }],
    ['unknown connection status', { status: 'future-ready' }],
  ])(
    'publishes valid error snapshots for %s and permits reconnecting with advertised none',
    async (_label, invalid) => {
      const harness = new FakeHarness()
      const controller = new WorkspaceController(await temporaryDirectory(), harness)
      controllers.push(controller)
      await controller.initialize()
      const published: WorkspaceSnapshot[] = []
      controller.subscribe((snapshot) => published.push(snapshot))
      vi.spyOn(harness, 'connect').mockResolvedValueOnce({
        status: 'ready',
        authenticated: true,
        error: null,
        models: harness.models,
        ...invalid,
      } as unknown as WorkspaceSnapshot['connection'])
      const failed = await controller.connect()
      expect(failed.connection).toMatchObject({
        status: 'error',
        authenticated: false,
        error: expect.any(String),
        models: [],
      })
      expect(failed.connection.error).toMatch(/Invalid/)
      expect(snapshotSchema.safeParse(await controller.initialize()).success).toBe(true)
      expect(snapshotSchema.parse(controller.snapshot()).connection).toEqual(failed.connection)
      harness.models = [
        {
          id: 'test-model',
          name: 'Test',
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          defaultReasoningEffort: 'high',
        },
      ]
      const connected = await controller.connect()
      expect(connected.connection).toEqual({
        status: 'ready',
        authenticated: true,
        error: null,
        models: harness.models,
      })
      expect(published.map((snapshot) => snapshot.connection.status)).toEqual([
        'connecting',
        'error',
        'connecting',
        'ready',
      ])
      for (const snapshot of published) expect(snapshotSchema.parse(snapshot)).toEqual(snapshot)
      harness.models[0]!.supportedReasoningEfforts!.length = 0
      expect(snapshotSchema.parse(controller.snapshot()).connection).toEqual(connected.connection)
    },
  )
})
