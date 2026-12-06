import { realpath } from 'node:fs/promises'
import { relative } from 'node:path'
import {
  ATTACHMENT_LIMITS,
  type Attachment,
  type FileSelection,
  type ImageUpload,
} from '../../shared/attachments'
import type { Discussion, Project } from '../../shared/contracts'
import { isPersonal } from '../../shared/personal'
import { projectDirectory } from '../../shared/project-workspace'
import { isWithin, readProjectFile } from '../projects/project-files'
import { toolSessionId } from '../storage/paths'
import type { AttachmentStore } from './attachment-store'

export interface WorkspaceAttachmentsHost {
  requireOpen(): void
  discussion(id: string): Discussion
  project(id: string): Project
}

export class WorkspaceAttachments {
  constructor(
    private readonly attachmentStore: AttachmentStore,
    private readonly host: WorkspaceAttachmentsHost,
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
}
