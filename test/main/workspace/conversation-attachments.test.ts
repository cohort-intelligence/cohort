import { link, mkdir, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { ATTACHMENT_LIMITS } from '../../../src/shared/attachments'
import { StoragePaths } from '../../../src/main/storage/paths'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { controllers, deferred, fixture, idle, invoke } from './controller-fixture'

describe('conversation attachments', () => {
  it('opens project-external images on request, without loading their thumbnails first', async () => {
    const f = await fixture()
    const { scope, directory } = await f.controller.workbenchContext(f.projectId)
    const request = { discussionId: f.discussionId, sourceId: scope.sourceId }
    const outside = join(await temporaryDirectory(), 'outside image.png')
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
    await writeFile(outside, png)
    const thumbnail = { width: 1, height: 1, thumbnail: 'thumbnail' }
    const createThumbnail = vi.fn(() => thumbnail.thumbnail)
    const preview = (path: string, includeOriginal: boolean) =>
      f.controller.readImagePreview(
        request,
        { kind: 'file', path },
        includeOriginal,
        createThumbnail,
      )
    const paths = [outside, pathToFileURL(outside).href, relative(directory, outside)]
    for (const path of [...paths, join(await temporaryDirectory(), 'not-present.png')]) {
      await expect(preview(path, false)).resolves.toBeNull()
    }
    expect(createThumbnail).not.toHaveBeenCalled()
    for (const path of paths) {
      await expect(preview(path, true)).resolves.toEqual({
        ...thumbnail,
        original: `data:image/png;base64,${png.toString('base64')}`,
      })
    }
  })

  it('loads project chat thumbnails from this discussion scratch folder only', async () => {
    const f = await fixture()
    const { scope } = await f.controller.workbenchContext(f.projectId)
    const request = { discussionId: f.discussionId, sourceId: scope.sourceId }
    const paths = new StoragePaths(f.directory)
    const scratch = paths.discussionScratch(f.projectId, f.discussionId)
    const otherScratch = paths.discussionScratch(f.projectId, 'other-discussion')
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
    for (const directory of [scratch, otherScratch]) {
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'screenshot.png'), png)
    }
    const preview = (path: string) =>
      f.controller.readImagePreview(request, { kind: 'file', path }, false, () => 'thumbnail')
    await expect(preview(pathToFileURL(join(scratch, 'screenshot.png')).href)).resolves.toEqual({
      width: 1,
      height: 1,
      thumbnail: 'thumbnail',
    })
    await expect(preview(join(otherScratch, 'screenshot.png'))).resolves.toBeNull()

    const hardlink = join(scratch, 'linked.png')
    await link(join(otherScratch, 'screenshot.png'), hardlink)
    await expect(preview(hardlink)).resolves.toBeNull()
    if (process.platform !== 'win32') {
      const alias = join(scratch, 'alias.png')
      await symlink(join(otherScratch, 'screenshot.png'), alias)
      await expect(preview(alias)).resolves.toBeNull()
    }
  })

  it('rejects stale image scopes before reading the file', async () => {
    const f = await fixture()
    await expect(
      f.controller.readImagePreview(
        { discussionId: f.discussionId, sourceId: 'stale-source' },
        { kind: 'file', path: 'missing.png' },
        false,
        vi.fn(),
      ),
    ).rejects.toThrow('source workspace changed')
  })

  it('does not decode directories or oversized local files as images', async () => {
    const f = await fixture()
    const { scope } = await f.controller.workbenchContext(f.projectId)
    const request = { discussionId: f.discussionId, sourceId: scope.sourceId }
    const directory = await temporaryDirectory()
    const path = join(directory, 'oversize.png')
    await writeFile(path, '')
    await truncate(path, ATTACHMENT_LIMITS.imageBytes + 1)
    const createThumbnail = vi.fn()
    const preview = (path: string) =>
      f.controller.readImagePreview(request, { kind: 'file', path }, true, createThumbnail)

    await expect(preview(directory)).rejects.toThrow('Select a regular image file')
    await expect(preview(path)).rejects.toThrow('20 MiB')
    expect(createThumbnail).not.toHaveBeenCalled()
  })

  it('rejects oversized dimensions before decoding a linked image', async () => {
    const f = await fixture()
    const { scope } = await f.controller.workbenchContext(f.projectId)
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200002000000020000806000000', 'hex')
    await writeFile(join(f.root, 'oversize.png'), png)
    const createThumbnail = vi.fn()
    await expect(
      f.controller.readImagePreview(
        { discussionId: f.discussionId, sourceId: scope.sourceId },
        { kind: 'file', path: 'oversize.png' },
        false,
        createThumbnail,
      ),
    ).rejects.toThrow('20 megapixels')
    expect(createThumbnail).not.toHaveBeenCalled()
  })

  it.each(['delegation', 'meeting'] as const)(
    'passes immutable external context to a teammate during %s',
    async (phase) => {
      const f = await fixture()
      const external = join(await temporaryDirectory(), 'acceptance.txt')
      await writeFile(external, 'Shared acceptance criteria for this discussion')
      const selection = await f.controller.importSelectedFiles(
        f.discussionId,
        [external],
        'context',
      )
      await f.controller.command({
        type: 'set-context',
        discussionId: f.discussionId,
        paths: [],
        attachmentIds: selection.attachments.map((attachment) => attachment.id),
      })
      await rm(external)
      f.harness.behavior = async (context, _prompt, tools, callbacks) => {
        if (context.member.id === 'coordinator') {
          if (phase === 'delegation')
            await invoke(tools, 'call_agent', {
              memberId: 'implementer',
              instruction: 'Review the acceptance criteria.',
              readOnly: true,
            })
          else
            await invoke(tools, 'team_meeting', {
              memberIds: ['implementer'],
              agenda: 'Review the acceptance criteria.',
            })
        }
        callbacks.event({
          type: 'message',
          id: 'context-conclusion',
          content: `${context.member.id} reviewed the context.`,
        })
      }
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Ask a teammate to review this context.',
      })
      await idle(f.controller)
      expect(
        f.harness.calls.filter((call) => call.context.purpose === phase).map((call) => call.prompt),
      ).toEqual([expect.stringContaining('Shared acceptance criteria for this discussion')])
      expect(f.controller.snapshot().storageError).toBeNull()
      expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    },
  )

  it('uses native selections for project references and immutable external Context files', async () => {
    const f = await fixture()
    const external = join(await temporaryDirectory(), 'reference.txt')
    await writeFile(external, 'External acceptance criteria')
    const selected = await f.controller.importSelectedFiles(
      f.discussionId,
      [join(f.root, 'feature.ts'), external],
      'context',
    )
    expect(selected.paths).toEqual(['feature.ts'])
    await f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: selected.paths,
      attachmentIds: selected.attachments.map((attachment) => attachment.id),
    })
    await rm(external)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Read this context',
    })
    await idle(f.controller)
    expect(f.harness.calls[0]!.prompt).toContain('External acceptance criteria')
    const retained = await new WorkspaceStore(f.directory).load()
    expect(retained.discussions[0]!.contextAttachments).toEqual(selected.attachments)
    await expect(
      f.controller.command({
        type: 'set-context',
        discussionId: f.discussionId,
        paths: [],
        expectedContext: { paths: [], attachmentIds: [] },
      }),
    ).rejects.toThrow('Context changed')
  })

  it('rejects a stale Context save when another selection commits during file validation', async () => {
    const f = await fixture()
    const files = await import('../../../src/main/projects/project-files')
    const original = files.readProjectFile
    const validating = deferred()
    const release = deferred()
    vi.spyOn(files, 'readProjectFile').mockImplementationOnce(async (...args) => {
      validating.resolve()
      await release.promise
      return original(...args)
    })
    const pending = f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: ['feature.ts'],
      expectedContext: { paths: [], attachmentIds: [] },
    })
    await validating.promise
    const external = join(await temporaryDirectory(), 'criteria.txt')
    await writeFile(external, 'Latest acceptance criteria')
    const selection = await f.controller.importSelectedFiles(f.discussionId, [external], 'context')
    await f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: [],
      attachmentIds: selection.attachments.map((attachment) => attachment.id),
    })
    release.resolve()
    await expect(pending).rejects.toThrow('Context changed')
    expect(f.controller.snapshot().discussions[0]!.contextAttachments).toEqual(
      selection.attachments,
    )
    expect(f.controller.snapshot().discussions[0]!.contextFiles).toEqual([])
  })

  it('keeps attachments isolated between discussions in the same repository across restart', async () => {
    const f = await fixture()
    const external = join(await temporaryDirectory(), 'private-context.txt')
    await writeFile(external, 'Context for this discussion only')
    const { attachments } = await f.controller.importSelectedFiles(
      f.discussionId,
      [external],
      'context',
    )
    const attachment = attachments[0]!
    await f.controller.command({
      type: 'set-context',
      discussionId: f.discussionId,
      paths: [],
      attachmentIds: [attachment.id],
    })
    const snapshot = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
    })
    const other = snapshot.discussions.find((discussion) => discussion.id !== f.discussionId)!
    await expect(f.controller.readAttachment(other.id, attachment.id)).rejects.toThrow()
    await expect(
      f.controller.command({
        type: 'set-context',
        discussionId: other.id,
        paths: [],
        attachmentIds: [attachment.id],
      }),
    ).rejects.toThrow()
    await f.controller.shutdown()
    await rm(external)
    const restored = new WorkspaceController(f.directory)
    controllers.push(restored)
    await restored.initialize()
    expect(await restored.readAttachment(f.discussionId, attachment.id)).toMatchObject({
      content: 'Context for this discussion only',
    })
    await expect(restored.readAttachment(other.id, attachment.id)).rejects.toThrow()
  })
})
