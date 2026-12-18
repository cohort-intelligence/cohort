import { z } from 'zod'
import { linkAttachmentSchema } from './attachments'

export const IMAGE_PREVIEW_LIMITS = { width: 480, height: 270, pixels: 20_000_000 } as const

const identifier = z.string().min(1).max(160)
export const imagePreviewScopeSchema = z
  .object({ discussionId: identifier, sourceId: identifier })
  .strict()
export type ImagePreviewScope = z.infer<typeof imagePreviewScopeSchema>

export const imageReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('https'), url: linkAttachmentSchema }).strict(),
  z
    .object({
      kind: z.literal('file'),
      path: z
        .string()
        .min(1)
        .max(4096)
        .regex(/^[^\u0000-\u001f]+$/),
    })
    .strict(),
])
export type ImageReference = z.infer<typeof imageReferenceSchema>

export const imagePreviewSchema = z
  .object({
    thumbnail: z.string(),
    original: z.string().optional(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict()
export type ImagePreview = z.infer<typeof imagePreviewSchema>
