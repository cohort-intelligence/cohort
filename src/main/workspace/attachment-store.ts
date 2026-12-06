import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AgentImage } from '../agents/runtime/interfaces/runtime'
import { StoragePaths } from '../storage/paths'
import {
  ATTACHMENT_LIMITS,
  attachmentIdSchema,
  attachmentSchema,
  uniqueAttachments,
  type Attachment,
  type ImageUpload,
} from '../../shared/attachments'

const BATCH_LIMIT_ERROR =
  'This selection exceeds the 40 MiB attachment limit. Add fewer files at once.'

function imageMediaType(bytes: Buffer): string {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png'
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg'
  if (
    bytes.length >= 16 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp'
  throw new Error(
    'Choose a PNG, JPEG or WebP image. The file contents must match a supported image format.',
  )
}

function attachmentIdentity(kind: Attachment['kind'], name: string, bytes: Buffer): string {
  return createHash('sha256')
    .update(kind)
    .update('\0')
    .update(name)
    .update('\0')
    .update(bytes)
    .digest('hex')
}

export class AttachmentStore {
  private readonly paths: StoragePaths

  constructor(directory: string) {
    this.paths = new StoragePaths(directory)
  }

  private root(sessionId: string): string {
    return this.paths.attachments(sessionId)
  }

  async importPaths(
    sessionId: string,
    paths: string[],
    kind: Attachment['kind'],
  ): Promise<Attachment[]> {
    if (paths.length > ATTACHMENT_LIMITS.count)
      throw new Error(`Select between 1 and ${ATTACHMENT_LIMITS.count} files.`)
    const maximum = kind === 'image' ? ATTACHMENT_LIMITS.imageBytes : ATTACHMENT_LIMITS.textBytes
    const files = []
    let totalBytes = 0
    for (const path of paths) {
      const info = await stat(path)
      if (!info.isFile()) throw new Error('Select files, not directories.')
      if (info.size > maximum)
        throw new Error(`${basename(path)} exceeds the ${maximum / 1024 / 1024} MiB file limit.`)
      totalBytes += info.size
      if (totalBytes > ATTACHMENT_LIMITS.batchBytes) throw new Error(BATCH_LIMIT_ERROR)
      files.push({ name: basename(path), bytes: await readFile(path) })
    }
    return this.import(sessionId, files, kind)
  }

  async importImages(sessionId: string, uploads: ImageUpload[]): Promise<Attachment[]> {
    if (uploads.length > ATTACHMENT_LIMITS.count)
      throw new Error(`Select between 1 and ${ATTACHMENT_LIMITS.count} files.`)
    let totalBytes = 0
    for (const { name, data } of uploads) {
      if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))
        throw new Error(`The image data for ${name} is not valid base64.`)
      const bytes = (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
      if (bytes > ATTACHMENT_LIMITS.imageBytes)
        throw new Error(`${name} must be non-empty and no larger than 20 MiB.`)
      totalBytes += bytes
      if (totalBytes > ATTACHMENT_LIMITS.batchBytes) throw new Error(BATCH_LIMIT_ERROR)
    }
    return this.import(
      sessionId,
      uploads.map(({ name, data }) => ({ name, bytes: Buffer.from(data, 'base64') })),
      'image',
    )
  }

  private async import(
    sessionId: string,
    files: { name: string; bytes: Buffer }[],
    kind: Attachment['kind'],
  ): Promise<Attachment[]> {
    if (!files.length || files.length > ATTACHMENT_LIMITS.count)
      throw new Error(`Select between 1 and ${ATTACHMENT_LIMITS.count} files.`)
    if (files.reduce((size, file) => size + file.bytes.length, 0) > ATTACHMENT_LIMITS.batchBytes)
      throw new Error(BATCH_LIMIT_ERROR)
    const prepared = files.map(({ name, bytes }) => {
      const maximum = kind === 'image' ? ATTACHMENT_LIMITS.imageBytes : ATTACHMENT_LIMITS.textBytes
      if (!bytes.length || bytes.length > maximum)
        throw new Error(
          `${name} must be non-empty and no larger than ${maximum / 1024 / 1024} MiB.`,
        )
      if (/[/\\\u0000-\u001f]/.test(name))
        throw new Error('Attachment names cannot contain paths or control characters.')
      let mediaType = 'text/plain'
      if (kind === 'image') mediaType = imageMediaType(bytes)
      else {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        if (content.includes('\0'))
          throw new Error(`${name} is not a text file. Use Images for pictures.`)
      }
      const id = attachmentIdentity(kind, name, bytes)
      return {
        attachment: attachmentSchema.parse({ id, name, kind, mediaType, bytes: bytes.length }),
        bytes,
      }
    })
    const root = this.root(sessionId)
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const { attachment, bytes } of prepared) {
      await writeFile(join(root, attachment.id), bytes, { mode: 0o600 })
      await writeFile(join(root, `${attachment.id}.json`), JSON.stringify(attachment), {
        mode: 0o600,
      })
    }
    return uniqueAttachments(prepared.map((file) => file.attachment))
  }

  async get(sessionId: string, id: string): Promise<Attachment> {
    attachmentIdSchema.parse(id)
    const attachment = attachmentSchema.parse(
      JSON.parse(await readFile(join(this.root(sessionId), `${id}.json`), 'utf8')),
    )
    if (attachment.id !== id)
      throw new Error('The saved attachment identity does not match its reference.')
    return attachment
  }

  async resolve(
    sessionId: string,
    ids: string[],
    kind?: Attachment['kind'],
  ): Promise<Attachment[]> {
    if (ids.length > ATTACHMENT_LIMITS.count) throw new Error('Too many attachments were selected.')
    const attachments = await Promise.all([...new Set(ids)].map((id) => this.get(sessionId, id)))
    if (kind && attachments.some((attachment) => attachment.kind !== kind))
      throw new Error(`Only ${kind === 'image' ? 'images' : 'text files'} can be used here.`)
    return attachments
  }

  async read(sessionId: string, id: string): Promise<{ attachment: Attachment; content: string }> {
    const attachment = await this.get(sessionId, id)
    const bytes = await readFile(join(this.root(sessionId), id))
    if (bytes.length !== attachment.bytes)
      throw new Error(`The saved attachment ${attachment.name} is incomplete.`)
    if (attachmentIdentity(attachment.kind, attachment.name, bytes) !== id)
      throw new Error(
        `The saved attachment ${attachment.name} has changed. Import it again before sending.`,
      )
    return {
      attachment,
      content:
        attachment.kind === 'image'
          ? `data:${attachment.mediaType};base64,${bytes.toString('base64')}`
          : new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    }
  }

  async images(sessionId: string, attachments: Attachment[]): Promise<AgentImage[]> {
    return Promise.all(
      uniqueAttachments(attachments.filter((attachment) => attachment.kind === 'image')).map(
        async ({ id }) => {
          const { attachment, content } = await this.read(sessionId, id)
          return {
            type: 'blob' as const,
            data: content.slice(content.indexOf(',') + 1),
            mimeType: attachment.mediaType,
            displayName: attachment.name,
          }
        },
      ),
    )
  }
}
