import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { imageSize } from 'image-size'
import { ATTACHMENT_LIMITS } from '../../shared/attachments'
import { IMAGE_PREVIEW_LIMITS, type ImagePreview } from '../../shared/image-preview'

export type CreateThumbnail = (original: string, width: number, height: number) => string
export type ConfirmImageFile = (canonicalPath: string, signal: AbortSignal) => Promise<boolean>

export const IMAGE_SIZE_ERROR = 'Image previews are limited to 20 MiB.'

function checkLocalImagePath(path: string): void {
  // Reject network/device paths and characters that could disguise the path in the dialog.
  if (
    /^[\\/]{2}/.test(path) ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(path) ||
    (process.platform === 'win32' &&
      (/^[a-z]:(?![\\/])/i.test(path) || path.replace(/^[a-z]:/i, '').includes(':')))
  )
    throw new Error('Use a valid local image file path.')
}

export function localImagePath(reference: string): string {
  const path = /^file:/i.test(reference) ? fileURLToPath(reference) : reference
  checkLocalImagePath(path)
  return path
}

export async function readConfirmedImageFile(
  path: string,
  confirm: ConfirmImageFile,
  signal: AbortSignal,
  requireCurrentSource: () => void,
): Promise<Buffer | null> {
  signal.throwIfAborted()
  const file = await realpath(path)
  checkLocalImagePath(file)
  const entry = await lstat(file)
  if (!entry.isFile()) throw new Error('Select a regular image file.')
  if (entry.size > ATTACHMENT_LIMITS.imageBytes) throw new Error(IMAGE_SIZE_ERROR)
  requireCurrentSource()
  if (!(await confirm(file, signal))) return null

  signal.throwIfAborted()
  const changed = 'The image file changed. Open the image again.'
  if ((await realpath(file)) !== file) throw new Error(changed)
  requireCurrentSource()
  const matches = (info: Stats): boolean =>
    info.isFile() &&
    info.dev === entry.dev &&
    info.ino === entry.ino &&
    info.size === entry.size &&
    info.mtimeMs === entry.mtimeMs &&
    info.ctimeMs === entry.ctimeMs
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    if (!matches(await handle.stat())) throw new Error(changed)
    const buffer = Buffer.alloc(entry.size + 1)
    let length = 0
    while (length < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== entry.size || !matches(await handle.stat())) throw new Error(changed)
    return buffer.subarray(0, length)
  } finally {
    await handle.close()
  }
}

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
