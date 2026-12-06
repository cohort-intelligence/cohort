import { z } from 'zod'

export const ATTACHMENT_LIMITS = {
  count: 20,
  imageBytes: 20 * 1024 * 1024,
  textBytes: 1024 * 1024,
  batchBytes: 40 * 1024 * 1024,
} as const

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
export const attachmentIdSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const attachmentSchema = z.object({
  id: attachmentIdSchema,
  name: z.string().min(1).max(255),
  kind: z.enum(['file', 'image']),
  mediaType: z.string().min(1),
  bytes: z.number().int().positive().max(ATTACHMENT_LIMITS.imageBytes),
})
export type Attachment = z.infer<typeof attachmentSchema>
export const fileSelectionSchema = z.object({
  paths: z.array(z.string()).max(ATTACHMENT_LIMITS.count),
  attachments: z.array(attachmentSchema).max(ATTACHMENT_LIMITS.count),
})
export type FileSelection = z.infer<typeof fileSelectionSchema>
export const imageUploadSchema = z.object({
  name: z.string().min(1).max(255),
  data: z
    .string()
    .min(1)
    .max(Math.ceil(ATTACHMENT_LIMITS.imageBytes / 3) * 4),
})
export type ImageUpload = z.infer<typeof imageUploadSchema>
export const LINK_URL_LIMIT = 4096
export const linkAttachmentSchema = z
  .string()
  .trim()
  .max(LINK_URL_LIMIT)
  .regex(/^https:\/\//i)
  .transform((value, context) => {
    const url = URL.parse(value)
    if (!url || url.href.length > LINK_URL_LIMIT || url.username || url.password) {
      context.addIssue({ code: 'custom', message: 'Enter a valid HTTPS link without credentials.' })
      return z.NEVER
    }
    return url.href
  })
export const attachmentPreviewSchema = z.object({
  attachment: attachmentSchema,
  content: z.string(),
})

export function uniqueAttachments(attachments: readonly Attachment[]): Attachment[] {
  return [...new Map(attachments.map((attachment) => [attachment.id, attachment])).values()]
}

export function contextSelectionKey(
  paths: readonly string[],
  attachmentIds: readonly string[],
): string {
  return JSON.stringify([[...new Set(paths)].sort(), [...new Set(attachmentIds)].sort()])
}

export function imageModelGuidance(
  images: readonly Pick<Attachment, 'mediaType' | 'bytes'>[],
  model?: {
    supportsVision?: boolean
    maxImages?: number
    maxImageBytes?: number
    imageMediaTypes?: string[]
  },
): string | null {
  if (!images.length) return null
  if (images.length > ATTACHMENT_LIMITS.count) return 'Attach at most 20 images to one message.'
  if (model?.supportsVision === false)
    return 'This model does not support images. Choose a vision-capable model; your draft is kept.'
  if (model?.maxImages !== undefined && images.length > model.maxImages)
    return `This model accepts at most ${model.maxImages} images. Remove an image or choose another model.`
  if (
    images.some(
      (image) =>
        (model?.maxImageBytes !== undefined && image.bytes > model.maxImageBytes) ||
        (model?.imageMediaTypes !== undefined && !model.imageMediaTypes.includes(image.mediaType)),
    )
  )
    return 'An attached image exceeds this model’s size or format limits. Remove it or choose another model.'
  return null
}
