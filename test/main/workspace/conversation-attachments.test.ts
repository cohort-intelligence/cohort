import { realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { controllers, deferred, fixture, idle, invoke } from './controller-fixture'

describe('conversation attachments', () => {
  it('opens an external image only after confirming its canonical path', async () => {
    const f = await fixture()
    const { scope } = await f.controller.workbenchContext(f.projectId)
    const request = { discussionId: f.discussionId, sourceId: scope.sourceId }
    const outside = join(await temporaryDirectory(), 'outside image.png')
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
    await writeFile(outside, png)
    const reference = { kind: 'file', path: pathToFileURL(outside).href } as const
    const createThumbnail = vi.fn(() => 'thumbnail')
    const confirm = vi.fn(async () => false)
    const preview = (includeOriginal: boolean) =>
      f.controller.readImagePreview(request, reference, includeOriginal, createThumbnail, confirm)

    await expect(preview(false)).resolves.toBeNull()
    expect(confirm).not.toHaveBeenCalled()
    await expect(preview(true)).resolves.toBeNull()
    expect(confirm).toHaveBeenCalledWith(await realpath(outside), expect.any(AbortSignal))
    expect(createThumbnail).not.toHaveBeenCalled()

    confirm.mockResolvedValueOnce(true)
    await expect(preview(true)).resolves.toEqual({
      width: 1,
      height: 1,
      thumbnail: 'thumbnail',
      original: `data:image/png;base64,${png.toString('base64')}`,
    })
    await expect(preview(false)).resolves.toBeNull()
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('rejects stale image scopes and does not open a file that changed during confirmation', async () => {
    const f = await fixture()
    const { scope } = await f.controller.workbenchContext(f.projectId)
    const request = { discussionId: f.discussionId, sourceId: scope.sourceId }
    const path = join(await temporaryDirectory(), 'outside.png')
    await writeFile(path, 'old fixture')
    const reference = { kind: 'file', path } as const
    const createThumbnail = vi.fn()
    const confirm = vi.fn(async () => {
      await writeFile(path, 'updated fixture contents')
      return true
    })
    await expect(
      f.controller.readImagePreview(
        { ...request, sourceId: 'stale-source' },
        reference,
        true,
        createThumbnail,
        confirm,
      ),
    ).rejects.toThrow('source workspace changed')
    expect(confirm).not.toHaveBeenCalled()
    await expect(
      f.controller.readImagePreview(request, reference, true, createThumbnail, confirm),
    ).rejects.toThrow('image file changed')
    expect(confirm).toHaveBeenCalledOnce()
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
