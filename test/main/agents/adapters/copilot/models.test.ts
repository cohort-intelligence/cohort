import type { ModelInfo } from '@github/copilot-sdk'
import { describe, expect, it } from 'vitest'
import { snapshotSchema } from '../../../../../src/shared/contracts'
import { callbacks, sdk, setup } from './test-support'

describe('Copilot adapter models', () => {
  it('discovers tier budgets and recreates the session when resetting long context', async () => {
    const { harness, context } = await setup()
    const model = sdk.models[0]!
    sdk.models[0] = {
      ...model,
      capabilities: {
        ...model.capabilities,
        limits: { max_context_window_tokens: 200000, max_output_tokens: 16000 },
      },
      billing: {
        tokenPrices: { maxPromptTokens: 184000, longContext: { maxPromptTokens: 984000 } },
      },
    }
    expect((await harness.connect()).models[0]?.contextWindows).toEqual({
      defaultTokens: 200000,
      longTokens: 1000000,
    })
    context.member.model = model.id
    context.member.contextTier = 'long'
    await harness.run(context, 'Long', [], callbacks())
    context.member.contextTier = undefined
    await harness.run(context, 'Default', [], callbacks())
    expect(sdk.configs.map((config) => config.contextTier)).toEqual(['long_context', undefined])
    await harness.stop()
  })

  it('requires advertised tiers, not just a large window', async () => {
    const { harness, context } = await setup()
    const model = sdk.models[0]!
    const explicit = {
      ...model,
      id: 'explicit',
      supportedContextTiers: ['default', 'long_context'],
    }
    sdk.models.push(explicit)
    model.capabilities.limits = { max_context_window_tokens: 1000000 }
    const { models } = await harness.connect()
    expect(models[0]?.contextWindows).toBeUndefined()
    expect(models[1]?.contextWindows).toBeDefined()
    context.member.model = model.id
    context.member.contextTier = 'long'
    await expect(harness.run(context, 'Unsupported', [], callbacks())).rejects.toThrow(
      'Long context is unavailable',
    )
    expect(sdk.configs).toHaveLength(0)
    await harness.stop()
  })

  it('preserves runtime-advertised none as discovery metadata and leaves SDK defaults unchanged', async () => {
    const { harness, context } = await setup()
    sdk.models[0] = {
      ...sdk.models[0]!,
      capabilities: { supports: { reasoningEffort: true } },
      supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'none',
    } as unknown as ModelInfo
    context.member.model = 'model-1'
    context.member.reasoningEffort = null
    context.project.team.members[0] = context.member
    const connection = await harness.connect()
    const snapshot = snapshotSchema.parse({
      version: 2,
      activeProjectId: context.project.id,
      projects: [context.project],
      discussions: [],
      knowledge: [],
      executions: [],
      checks: [],
      activities: [],
      approvals: [],
      storageError: null,
      connection,
    })
    expect(snapshot.connection.models[0]).toMatchObject({
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'none',
    })
    expect(snapshot.projects[0]!.team.members[0]!.reasoningEffort).toBeNull()
    await harness.run(context, 'SDK default', [], callbacks())
    expect(sdk.configs[0]!.reasoningEffort).toBeUndefined()
    await harness.stop()
  })

  it('rejects discovery-only none and forged unsupported session overrides without mapping to defaults', async () => {
    const { harness, context } = await setup()
    sdk.models[0] = {
      ...sdk.models[0]!,
      capabilities: { supports: { reasoningEffort: true } },
      supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'none',
    } as unknown as ModelInfo
    context.member.model = 'model-1'
    for (const effort of ['none', 'future-effort']) {
      Reflect.set(context.member, 'reasoningEffort', effort)
      await expect(harness.run(context, 'Reject the override', [], callbacks())).rejects.toThrow(
        `Reasoning effort "${effort}" is not supported as a Copilot session override.`,
      )
    }
    expect(sdk.configs).toEqual([])
    context.member.reasoningEffort = 'low'
    await harness.run(context, 'Valid override', [], callbacks())
    expect(sdk.configs[0]!.reasoningEffort).toBe('low')
    context.member.reasoningEffort = null
    await harness.run(context, 'SDK default', [], callbacks())
    expect(sdk.configs[1]!.reasoningEffort).toBeUndefined()
    await harness.stop()
  })

  it.each([
    ['reasoning effort flag', { supports: {} }],
    ['supports container', {}],
    ['capabilities container', undefined],
  ])(
    'preserves omitted %s after metadata recovery and rejects explicit overrides',
    async (_label, capabilities) => {
      const { harness, context } = await setup()
      const model = { id: 'model-1', name: 'Model 1', capabilities }
      sdk.models = [
        {
          ...model,
          supportedReasoningEfforts: ['future-effort'],
        } as unknown as ModelInfo,
      ]
      await expect(harness.connect()).rejects.toThrow(/Invalid Copilot model metadata/)
      expect(sdk.stop).toHaveBeenCalledOnce()
      sdk.models = [model as unknown as ModelInfo]
      const connection = await harness.connect()
      expect(connection).toMatchObject({ status: 'ready', authenticated: true, error: null })
      expect(connection.models).toHaveLength(1)
      expect(connection.models[0]).toMatchObject({ id: model.id, name: model.name })
      expect(connection.models[0]!.supportsReasoningEffort).toBeUndefined()
      expect(connection.models[0]!.supportedReasoningEfforts).toBeUndefined()
      const snapshot = snapshotSchema.parse({
        version: 2,
        activeProjectId: context.project.id,
        projects: [context.project],
        discussions: [],
        knowledge: [],
        executions: [],
        checks: [],
        activities: [],
        approvals: [],
        storageError: null,
        connection,
      })
      expect(snapshot.connection).toEqual(connection)
      expect(snapshot.connection.models[0]!.supportsReasoningEffort).toBeUndefined()
      context.member.model = model.id
      for (const effort of ['low', 'high'] as const) {
        context.member.reasoningEffort = effort
        await expect(
          harness.run(context, 'No unadvertised overrides', [], callbacks()),
        ).rejects.toThrow(`does not support reasoning effort "${effort}"`)
      }
      expect(sdk.configs).toEqual([])
      context.member.reasoningEffort = null
      await harness.run(context, 'SDK default', [], callbacks())
      expect(sdk.configs[0]!.reasoningEffort).toBeUndefined()
      expect(sdk.clients).toHaveLength(2)
      await harness.stop()
    },
  )

  it.each([
    ['unknown supported effort', { supportedReasoningEfforts: ['future-effort'] }],
    ['unknown default effort', { defaultReasoningEffort: 'future-effort' }],
    ['malformed capability', { capabilities: { supports: { reasoningEffort: 'yes' } } }],
    ['malformed supports container', { capabilities: { supports: null } }],
    ['malformed capabilities container', { capabilities: null }],
    ['missing model name', { name: undefined }],
  ])('rejects %s metadata before caching and allows a clean reconnect', async (_label, invalid) => {
    const { harness } = await setup()
    const valid = {
      id: 'model-1',
      name: 'Model 1',
      capabilities: { supports: { reasoningEffort: true } },
      supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultReasoningEffort: 'high',
    }
    sdk.models = [{ ...valid, ...invalid } as unknown as ModelInfo]
    await expect(harness.connect()).rejects.toThrow(/Invalid Copilot model metadata/)
    expect(sdk.stop).toHaveBeenCalledOnce()
    expect(sdk.configs).toEqual([])
    sdk.models = [valid as unknown as ModelInfo]
    const connected = await harness.connect()
    expect(connected).toMatchObject({
      status: 'ready',
      authenticated: true,
      error: null,
      models: [
        {
          id: 'model-1',
          supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high',
        },
      ],
    })
    expect(sdk.clients).toHaveLength(2)
    valid.supportedReasoningEfforts.push('future-effort')
    expect((await harness.connect()).models[0]!.supportedReasoningEfforts).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
    ])
    expect(sdk.clients).toHaveLength(2)
    await harness.stop()
  })

  it('exposes actual model effort capabilities and passes exact configured efforts without downgrading', async () => {
    const { harness, context } = await setup()
    sdk.models[0] = {
      ...sdk.models[0]!,
      capabilities: { supports: { reasoningEffort: true } } as ModelInfo['capabilities'],
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'high',
    }
    const connection = await harness.connect()
    expect(connection.models[0]).toMatchObject({
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'high',
    })
    context.member.model = 'model-1'
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      context.member.reasoningEffort = effort
      await harness.run(context, effort, [], callbacks())
      expect(sdk.configs.at(-1)!.reasoningEffort).toBe(effort)
    }
    expect(sdk.disconnect).toHaveBeenCalledTimes(4)
    await harness.stop()
  })

  it('rejects explicit effort for unknown, unavailable and unsupported effective models', async () => {
    const { harness, context } = await setup()
    context.member.reasoningEffort = 'high'
    await expect(harness.run(context, 'unknown', [], callbacks())).rejects.toThrow(
      /known effective model/,
    )
    context.member.model = 'missing-model'
    await expect(harness.run(context, 'missing', [], callbacks())).rejects.toThrow(/not available/)
    context.member.model = 'model-1'
    await expect(harness.run(context, 'unsupported', [], callbacks())).rejects.toThrow(
      /does not support/,
    )
    expect(sdk.configs).toEqual([])
    context.member.reasoningEffort = null
    await harness.run(context, 'SDK default', [], callbacks())
    expect(sdk.configs[0]!.reasoningEffort).toBeUndefined()
    await harness.stop()
  })

  it.each(['medium', 'max'] as const)(
    'rejects %s outside a reasoning-capable model’s actual advertised set',
    async (effort) => {
      const { harness, context } = await setup()
      sdk.models[0] = {
        ...sdk.models[0]!,
        capabilities: { supports: { reasoningEffort: true } } as ModelInfo['capabilities'],
        supportedReasoningEfforts: ['low'],
      }
      context.project.team.defaults.model = 'model-1'
      context.member.reasoningEffort = effort
      await expect(harness.run(context, 'no downgrade', [], callbacks())).rejects.toThrow(
        `does not support reasoning effort "${effort}"`,
      )
      expect(sdk.configs).toEqual([])
      await harness.stop()
    },
  )
})
