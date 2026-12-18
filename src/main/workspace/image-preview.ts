import { imageSize } from 'image-size'
import { IMAGE_PREVIEW_LIMITS, type ImagePreview } from '../../shared/image-preview'

export type CreateThumbnail = (original: string, width: number, height: number) => string

export function prepareImagePreview(
  bytes: Buffer,
  includeOriginal: boolean,
  createThumbnail: CreateThumbnail,
): ImagePreview {
  const invalidImage = 'Choose a valid PNG, JPEG or WebP image.'
  let metadata: ReturnType<typeof imageSize>
  try {
    metadata = imageSize(bytes)
  } catch (error) {
    throw new Error(invalidImage, { cause: error })
  }
  const { width, height, type } = metadata
  if ((type !== 'png' && type !== 'jpg' && type !== 'webp') || width < 1 || height < 1)
    throw new Error(invalidImage)
  if (width * height > IMAGE_PREVIEW_LIMITS.pixels)
    throw new Error('Image previews are limited to 20 megapixels.')

  const original = `data:image/${type === 'jpg' ? 'jpeg' : type};base64,${bytes.toString('base64')}`
  const scale = Math.min(
    1,
    IMAGE_PREVIEW_LIMITS.width / width,
    IMAGE_PREVIEW_LIMITS.height / height,
  )
  const thumbnail = createThumbnail(
    original,
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  )
  return { thumbnail, width, height, ...(includeOriginal ? { original } : {}) }
}
