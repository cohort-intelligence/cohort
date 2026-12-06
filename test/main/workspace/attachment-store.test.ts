import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { ATTACHMENT_LIMITS } from '../../../src/shared/attachments'
import { AttachmentStore } from '../../../src/main/workspace/attachment-store'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'

const session = toolSessionId('project', 'discussion')

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('application-owned attachments', () => {
  it('imports immutable external text without depending on the original file after restart', async () => {
    const root = await temporaryDirectory()
    const path = join(root, 'reference.txt')
    await writeFile(path, 'Original reference')
    const store = new AttachmentStore(root)
    const [file] = await store.importPaths(session, [path], 'file')
    expect(file).toMatchObject({ name: 'reference.txt', kind: 'file', mediaType: 'text/plain' })
    await rm(path)
    const restored = new AttachmentStore(root)
    expect(await restored.read(session, file!.id)).toMatchObject({
      content: 'Original reference',
    })
    expect(
      await readFile(join(new StoragePaths(root).attachments(session), file!.id), 'utf8'),
    ).toBe('Original reference')
    await expect(
      restored.read(toolSessionId('project', 'another-discussion'), file!.id),
    ).rejects.toThrow()
    await expect(
      restored.read(toolSessionId('another-project', 'discussion'), file!.id),
    ).rejects.toThrow()
    await expect(restored.read(session, '../reference.txt')).rejects.toThrow()
  })

  it('deduplicates images and supplies actual blob data to the model', async () => {
    const store = new AttachmentStore(await temporaryDirectory())
    const images = await store.importImages(session, [
      { name: 'screen.png', data: png },
      { name: 'screen.png', data: png },
    ])
    expect(images).toHaveLength(1)
    const restored = await store.read(session, images[0]!.id)
    expect(restored.content).toBe(`data:image/png;base64,${png}`)
    expect(await store.images(session, [...images, ...images])).toEqual([
      { type: 'blob', data: png, mimeType: 'image/png', displayName: 'screen.png' },
    ])
    await expect(store.resolve(session, [images[0]!.id], 'file')).rejects.toThrow('text files')
  })

  it('rejects unsupported, forged, empty and oversized image uploads explicitly', async () => {
    const store = new AttachmentStore(await temporaryDirectory())
    await expect(
      store.importImages(session, [{ name: 'screen.png', data: 'not base64!' }]),
    ).rejects.toThrow('base64')
    await expect(
      store.importImages(session, [
        { name: 'screen.png', data: Buffer.from('<svg/>').toString('base64') },
      ]),
    ).rejects.toThrow('PNG')
    await expect(store.importImages(session, [{ name: 'empty.png', data: '' }])).rejects.toThrow(
      'non-empty',
    )
    await expect(
      store.importImages(session, [{ name: '../screen.png', data: png }]),
    ).rejects.toThrow('paths')
    const path = join(await temporaryDirectory(), 'large.png')
    await writeFile(path, Buffer.alloc(ATTACHMENT_LIMITS.imageBytes + 1))
    await expect(store.importPaths(session, [path], 'image')).rejects.toThrow('file limit')
  })

  it('rejects binary external Context files without modifying the selected originals', async () => {
    const root = await temporaryDirectory()
    const path = join(root, 'binary.dat')
    const bytes = Buffer.from([0, 1, 2, 3])
    await writeFile(path, bytes)
    await expect(new AttachmentStore(root).importPaths(session, [path], 'file')).rejects.toThrow(
      'text file',
    )
    expect(await readFile(path)).toEqual(bytes)
  })

  it('handles maximum-size base64 images and exact batch limits without overflowing the validation stack', async () => {
    const store = new AttachmentStore(await temporaryDirectory())
    const bytes = Buffer.alloc(ATTACHMENT_LIMITS.imageBytes)
    Buffer.from(png, 'base64').copy(bytes)
    const data = bytes.toString('base64')
    const images = await store.importImages(session, [
      { name: 'large-first.png', data },
      { name: 'large-second.png', data },
    ])
    expect(images.map((image) => image.bytes)).toEqual([
      ATTACHMENT_LIMITS.imageBytes,
      ATTACHMENT_LIMITS.imageBytes,
    ])
    expect((await store.images(session, [images[0]!]))[0]).toMatchObject({ data })
    await expect(
      store.importImages(session, [
        { name: 'large-first.png', data },
        { name: 'large-second.png', data },
        { name: 'over-batch.png', data: png },
      ]),
    ).rejects.toThrow('40 MiB')
    await expect(
      store.importImages(session, [
        {
          name: 'over-image.png',
          data: Buffer.concat([bytes, Buffer.from([0])]).toString('base64'),
        },
      ]),
    ).rejects.toThrow('no larger than 20 MiB')
  })
})
