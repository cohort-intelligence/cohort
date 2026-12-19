import { describe, expect, it } from 'vitest'
import { contextSelectionKey, imageModelGuidance } from '../../src/shared/attachments'
import { commandSchema, messageSchema } from '../../src/shared/contracts'
import { ipcArguments } from '../../src/shared/ipc'

const image = { mediaType: 'image/png', bytes: 100 }
describe('attachment contracts and model guidance', () => {
  it('accepts image-only messages but rejects an empty message or forged attachment identity', () => {
    expect(
      commandSchema.parse({
        type: 'send',
        discussionId: 'discussion',
        content: '',
        attachmentIds: ['a'.repeat(64)],
      }),
    ).toMatchObject({ content: '' })
    expect(
      commandSchema.safeParse({ type: 'send', discussionId: 'discussion', content: '' }).success,
    ).toBe(false)
    expect(ipcArguments.readAttachment.safeParse(['project', '../../secrets']).success).toBe(false)
  })
  it('accepts local image references but not remote images through the preview bridge', () => {
    const scope = { discussionId: 'discussion', sourceId: 'source' }
    const args = ipcArguments.readImagePreview
    expect(args.safeParse([scope, { kind: 'file', path: 'image.png' }, true]).success).toBe(true)
    expect(
      args.safeParse([scope, { kind: 'https', url: 'https://example.test/image.png' }, true])
        .success,
    ).toBe(false)
  })
  it('checks advertised visual capability, count, format and size without inventing missing metadata', () => {
    expect(imageModelGuidance([image])).toBeNull()
    expect(imageModelGuidance([image], { supportsVision: false })).toContain('does not support')
    expect(imageModelGuidance([image, image], { maxImages: 1 })).toContain('at most 1')
    expect(imageModelGuidance([image], { imageMediaTypes: ['image/jpeg'] })).toContain('format')
    expect(imageModelGuidance([image], { maxImageBytes: 99 })).toContain('size')
    expect(
      imageModelGuidance([image], { supportsVision: true, maxImages: 1, maxImageBytes: 100 }),
    ).toBeNull()
  })
  it('compares pending Context selections independently of ordering and duplicates', () => {
    expect(contextSelectionKey(['b', 'a', 'a'], ['id'])).toBe(
      contextSelectionKey(['a', 'b'], ['id']),
    )
    expect(contextSelectionKey(['a'], [])).not.toBe(contextSelectionKey(['a'], ['id']))
  })

  it('persists a complete discussion message with both Context references and images at their limits', () => {
    const attachments = Array.from({ length: 40 }, (_, index) => ({
      id: index.toString(16).padStart(64, '0'),
      name: `${index}.reference`,
      kind: index < 20 ? 'file' : 'image',
      mediaType: index < 20 ? 'text/plain' : 'image/png',
      bytes: 1,
    }))
    expect(
      messageSchema.parse({
        id: 'message',
        role: 'user',
        memberId: null,
        content: 'Use the supplied references',
        createdAt: 1,
        status: 'complete',
        attachments,
      }).attachments,
    ).toEqual(attachments)
  })
})
