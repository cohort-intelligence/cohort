import { ATTACHMENT_LIMITS, IMAGE_MEDIA_TYPES, type ImageUpload } from '../../shared/attachments'

export async function imageUploads(files: readonly File[]): Promise<ImageUpload[]> {
  if (!files.length || files.length > ATTACHMENT_LIMITS.count)
    throw new Error('Choose between 1 and 20 images.')
  if (files.reduce((size, file) => size + file.size, 0) > ATTACHMENT_LIMITS.batchBytes)
    throw new Error('This selection exceeds the 40 MiB attachment limit.')
  for (const file of files) {
    if (file.type && !IMAGE_MEDIA_TYPES.some((type) => type === file.type))
      throw new Error(`${file.name} is not a supported image. Choose PNG, JPEG or WebP.`)
    if (!file.size || file.size > ATTACHMENT_LIMITS.imageBytes)
      throw new Error(`${file.name} must be non-empty and no larger than 20 MiB.`)
  }
  return Promise.all(
    files.map(
      (file) =>
        new Promise<ImageUpload>((resolve, reject) => {
          const reader = new FileReader()
          reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}.`))
          reader.onabort = () => reject(new Error(`Reading ${file.name} was interrupted.`))
          reader.onload = () => {
            if (typeof reader.result !== 'string') reject(new Error(`Could not read ${file.name}.`))
            else
              resolve({
                name: file.name || 'screenshot.png',
                data: reader.result.slice(reader.result.indexOf(',') + 1),
              })
          }
          reader.readAsDataURL(file)
        }),
    ),
  )
}
