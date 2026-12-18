import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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
import { fetchPreviewImage } from '../network/preview-image'
import { isWithin, readProjectBytes, readProjectFile } from '../projects/project-files'
import { toolSessionId } from '../storage/paths'
import type { SessionFileStore } from '../tools/storage/session-files'
import type { AttachmentStore } from './attachment-store'
import { prepareImagePreview, type CreateThumbnail } from './image-preview'

export interface WorkspaceAttachmentsHost {
  requireOpen(): void
  discussion(id: string): Discussion
  project(id: string): Project
}

export class WorkspaceAttachments {
  constructor(
    private readonly attachmentStore: AttachmentStore,
    private readonly host: WorkspaceAttachmentsHost,
    private readonly sessionFiles: SessionFileStore,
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
  ): Promise<ImagePreview> {
    const projectForScope = (): Project => {
      this.host.requireOpen()
      const project = this.host.project(this.host.discussion(scope.discussionId).projectId)
      if ((project.workspace?.id ?? project.id) !== scope.sourceId)
        throw new Error('The source workspace changed. Open the image again.')
      return project
    }
    const project = projectForScope()
    const directory = projectDirectory(project)
    if (reference.kind === 'https' && !includeOriginal)
      throw new Error('Open the image preview before loading a remote image.')
    const bytes =
      reference.kind === 'https'
        ? await fetchPreviewImage(reference.url, signal)
        : await this.readImageFile(project, scope.discussionId, directory, reference.path)
    if (projectDirectory(projectForScope()) !== directory)
      throw new Error('The source workspace changed. Open the image again.')
    return prepareImagePreview(bytes, includeOriginal, createThumbnail)
  }

  private async readImageFile(
    project: Project,
    discussionId: string,
    directory: string,
    reference: string,
  ): Promise<Buffer> {
    const path = /^file:/i.test(reference) ? fileURLToPath(reference) : reference
    if (/^(?:\\\\|\/\/)/.test(path))
      throw new Error('Use an image path inside the current project or session.')
    if (!isPersonal(project))
      return readProjectBytes(
        directory,
        path,
        ATTACHMENT_LIMITS.imageBytes,
        'Image previews are limited to 20 MiB.',
      )
    const sessionId = toolSessionId(project.id, discussionId)
    const root = this.sessionFiles.paths.sessionScratch(sessionId)
    return (await this.sessionFiles.readBytes(sessionId, relative(root, resolve(root, path)))).bytes
  }
}
