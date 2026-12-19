import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import {
  ATTACHMENT_LIMITS,
  type Attachment,
  type FileSelection,
  type ImageUpload,
} from '../../shared/attachments'
import type { Discussion, Project } from '../../shared/contracts'
import type { ImagePreview, ImagePreviewScope, ImageReference } from '../../shared/image-preview'
import { isPersonal } from '../../shared/personal'
import { projectDirectory } from '../../shared/project-workspace'
import { isWithin, readProjectFile } from '../projects/project-files'
import { toolSessionId, type StoragePaths } from '../storage/paths'
import type { AttachmentStore } from './attachment-store'
import {
  prepareImagePreview,
  readLocalImageFile,
  resolveLocalImagePath,
  type CreateThumbnail,
} from './image-preview'

export interface WorkspaceAttachmentsHost {
  requireOpen(): void
  discussion(id: string): Discussion
  project(id: string): Project
}

export class WorkspaceAttachments {
  constructor(
    private readonly attachmentStore: AttachmentStore,
    private readonly host: WorkspaceAttachmentsHost,
    private readonly paths: StoragePaths,
  ) {}

  async importSelectedFiles(
    discussionId: string,
    paths: string[],
    kind: 'context' | 'images',
  ): Promise<FileSelection> {
    this.host.requireOpen()
    const discussion = this.host.discussion(discussionId)
    const project = this.host.project(discussion.projectId)
    const sessionId = toolSessionId(project.id, discussion.id)
    if (paths.length > ATTACHMENT_LIMITS.count) throw new Error('Select at most 20 files at once.')
    if (!paths.length) return { paths: [], attachments: [] }
    if (kind === 'images' || isPersonal(project))
      return {
        paths: [],
        attachments: await this.attachmentStore.importPaths(
          sessionId,
          paths,
          kind === 'images' ? 'image' : 'file',
        ),
      }
    const directory = await realpath(projectDirectory(project))
    const projectPaths: string[] = []
    const externalPaths: string[] = []
    for (const path of paths) {
      const canonical = await realpath(path)
      if (isWithin(directory, canonical)) {
        const relativePath = relative(directory, canonical).replaceAll('\\', '/')
        await readProjectFile(directory, relativePath)
        projectPaths.push(relativePath)
      } else externalPaths.push(canonical)
    }
    return {
      paths: [...new Set(projectPaths)],
      attachments: externalPaths.length
        ? await this.attachmentStore.importPaths(sessionId, externalPaths, 'file')
        : [],
    }
  }

  async importImages(discussionId: string, files: ImageUpload[]): Promise<Attachment[]> {
    this.host.requireOpen()
    const discussion = this.host.discussion(discussionId)
    return this.attachmentStore.importImages(
      toolSessionId(discussion.projectId, discussion.id),
      files,
    )
  }

  async readAttachment(discussionId: string, attachmentId: string) {
    this.host.requireOpen()
    const discussion = this.host.discussion(discussionId)
    return this.attachmentStore.read(
      toolSessionId(discussion.projectId, discussion.id),
      attachmentId,
    )
  }

  async readImagePreview(
    scope: ImagePreviewScope,
    reference: ImageReference,
    includeOriginal: boolean,
    createThumbnail: CreateThumbnail,
    signal: AbortSignal,
  ): Promise<ImagePreview | null> {
    const projectForScope = (): Project => {
      this.host.requireOpen()
      const project = this.host.project(this.host.discussion(scope.discussionId).projectId)
      if ((project.workspace?.id ?? project.id) !== scope.sourceId)
        throw new Error('The source workspace changed. Open the image again.')
      return project
    }
    const project = projectForScope()
    const directory = projectDirectory(project)
    const scratch = this.paths.discussionScratch(project.id, scope.discussionId)
    const personal = isPersonal(project)
    const target = resolveLocalImagePath(personal ? scratch : directory, reference.path)
    const thumbnailRoot = includeOriginal
      ? undefined
      : await this.thumbnailRoot(target, scratch, personal ? undefined : directory)
    signal.throwIfAborted()
    if (thumbnailRoot === null) return null
    const bytes = await readLocalImageFile(target, signal, thumbnailRoot)
    signal.throwIfAborted()
    if (projectDirectory(projectForScope()) !== directory)
      throw new Error('The source workspace changed. Open the image again.')
    return bytes === null ? null : prepareImagePreview(bytes, includeOriginal, createThumbnail)
  }

  private async thumbnailRoot(
    target: string,
    scratch: string,
    directory?: string,
  ): Promise<string | null> {
    if (directory) {
      const workspace = await realpath(directory)
      if (isWithin(directory, target) || isWithin(workspace, target)) return workspace
    }
    // Resolve the app's data root, not the scratch folder: a link inside scratch cannot widen the scope.
    const canonicalScratch = resolve(
      await realpath(this.paths.root),
      relative(this.paths.root, scratch),
    )
    return isWithin(scratch, target) || isWithin(canonicalScratch, target) ? canonicalScratch : null
  }
}
