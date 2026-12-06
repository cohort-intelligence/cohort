import { describe, expect, it } from 'vitest'
import { callbacks, sdk, setup } from './test-support'

describe('Copilot adapter images', () => {
  it('sends actual image blobs and replays earlier images only for a recreated native session', async () => {
    const { harness, context } = await setup()
    const earlier = {
      type: 'blob' as const,
      data: 'b2xk',
      mimeType: 'image/png',
      displayName: 'earlier.png',
    }
    const current = {
      type: 'blob' as const,
      data: 'bmV3',
      mimeType: 'image/png',
      displayName: 'current.png',
    }
    context.historyAttachments = [earlier]
    context.attachments = [current]
    await harness.run(context, 'Inspect both screenshots', [], callbacks())
    expect(sdk.inputs[0]!.attachments).toEqual([earlier, current])
    await harness.run(context, 'Inspect the new screenshot', [], callbacks())
    expect(sdk.inputs[1]!.attachments).toEqual([current])
    expect(sdk.configs).toHaveLength(1)
    await harness.stop()
  })

  it('discovers model vision metadata and rejects incompatible image inputs before sending', async () => {
    const { harness, context } = await setup()
    context.member.model = 'model-1'
    sdk.models = [
      {
        id: 'model-1',
        name: 'Model 1',
        capabilities: {
          supports: { reasoningEffort: false, vision: true },
          limits: {
            max_context_window_tokens: 10000,
            vision: {
              supported_media_types: ['image/png'],
              max_prompt_images: 1,
              max_prompt_image_size: 3,
            },
          },
        },
      },
    ]
    expect((await harness.connect()).models[0]).toMatchObject({
      supportsVision: true,
      imageMediaTypes: ['image/png'],
      maxImages: 1,
      maxImageBytes: 3,
    })
    context.attachments = [
      { type: 'blob', data: 'aGVsbG8=', mimeType: 'image/png', displayName: 'large.png' },
    ]
    await expect(harness.run(context, 'Inspect', [], callbacks())).rejects.toThrow('size limit')
    context.attachments = [{ type: 'blob', data: 'b2s=', mimeType: 'image/jpeg' }]
    await expect(harness.run(context, 'Inspect', [], callbacks())).rejects.toThrow(
      'does not accept',
    )
    context.attachments = [
      { type: 'blob', data: 'b2s=', mimeType: 'image/png' },
      { type: 'blob', data: 'b2s=', mimeType: 'image/png' },
    ]
    await expect(harness.run(context, 'Inspect', [], callbacks())).rejects.toThrow('at most 1')
    expect(sdk.inputs).toEqual([])
    context.attachments = [{ type: 'blob', data: 'b2s=', mimeType: 'image/png' }]
    await harness.run(context, 'Inspect', [], callbacks())
    expect(sdk.inputs[0]!.attachments).toEqual(context.attachments)
    await harness.stop()
  })

  it('reports a non-visual model explicitly and keeps a subsequent text turn usable', async () => {
    const { harness, context } = await setup()
    context.member.model = 'model-1'
    sdk.models[0]!.capabilities.supports.vision = false
    context.attachments = [{ type: 'blob', data: 'b2s=', mimeType: 'image/png' }]
    await expect(harness.run(context, 'Inspect', [], callbacks())).rejects.toThrow(
      'does not support images',
    )
    context.attachments = []
    await harness.run(context, 'Text only', [], callbacks())
    expect(sdk.inputs[0]!.attachments).toBeUndefined()
    await harness.stop()
  })
})
