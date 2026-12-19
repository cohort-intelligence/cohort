import { z } from 'zod'

import { type Attachment, type FileSelection, type ImageUpload } from '../attachments'
import type { ImagePreview, ImagePreviewScope, ImageReference } from '../image-preview'

import {
  type PluginCheck,
  type SkillImportPreview,
  type SkillImportSource,
} from '../plugin-library'

import { pluginSchema } from '../team-model'
import type {
  PluginUpdatePreview,
  PluginUpdateRequest,
  PluginUpdateResult,
} from '../plugin-updates'
import type {
  ToolImportCatalogue,
  ToolImportPreview,
  ToolImportRequest,
  ToolImportSelection,
  ToolImportSource,
} from '../tool-import'

import type { ModelProvider, NativeModelProviderKind } from '../model-provider'
import type { ProviderProfile, ProviderProfileInput } from '../provider-profiles'

import { type WorkspaceSnapshot } from './workspace'

import { type WorkspaceCommand } from './commands'
import type { WorkbenchContext, WorkbenchFile, WorkbenchScope } from '../workbench'
import type { TerminalBridge } from '../terminal'
import type { GitBridge } from '../git-diffs'

export interface DesktopBridge {
  bootstrap(): Promise<WorkspaceSnapshot>
  checkForUpdates(): Promise<WorkspaceSnapshot>
  command(command: WorkspaceCommand): Promise<WorkspaceSnapshot>
  openProject(): Promise<WorkspaceSnapshot>
  connect(): Promise<WorkspaceSnapshot>
  checkModelConnections(): Promise<WorkspaceSnapshot>
  listProviderModels(provider: ModelProvider): Promise<WorkspaceSnapshot>
  saveProvider(
    profile: ProviderProfileInput,
  ): Promise<{ profile: ProviderProfile; snapshot: WorkspaceSnapshot }>
  startModelLogin(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot>
  cancelModelLogin(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot>
  signOutModel(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot>
  importTeam(projectId: string): Promise<WorkspaceSnapshot>
  exportTeam(projectId: string): Promise<void>
  choosePluginDirectory(): Promise<string | null>
  discoverToolImportSources(projectId?: string): Promise<ToolImportCatalogue>
  chooseToolImportSource(selection: ToolImportSelection): Promise<ToolImportSource | null>
  previewToolImport(request: ToolImportRequest): Promise<ToolImportPreview>
  cancelToolImport(requestId: string): Promise<void>
  discardToolImportPreview(previewId: string): Promise<void>
  previewPluginUpdates(request: PluginUpdateRequest): Promise<PluginUpdatePreview>
  cancelPluginUpdate(requestId: string): Promise<void>
  applyPluginUpdates(requestId: string): Promise<PluginUpdateResult[]>
  previewSkills(source: SkillImportSource, setupId?: string): Promise<SkillImportPreview>
  checkPlugin(input: {
    plugin: z.infer<typeof pluginSchema>
    credentials?: Record<string, string>
  }): Promise<PluginCheck>
  workbenchContext(projectId: string): Promise<WorkbenchContext>
  readWorkbenchFile(scope: WorkbenchScope, path: string): Promise<WorkbenchFile>
  git: GitBridge
  terminal: TerminalBridge
  openExternal(url: string): Promise<void>
  copy(text: string): Promise<void>
  chooseFiles(discussionId: string, kind: 'context' | 'images'): Promise<FileSelection>
  importImages(discussionId: string, files: ImageUpload[]): Promise<Attachment[]>
  readAttachment(
    discussionId: string,
    attachmentId: string,
  ): Promise<{
    attachment: Attachment
    content: string
  }>
  // Returns null when an external image needs confirmation or the user cancels.
  readImagePreview(
    scope: ImagePreviewScope,
    reference: ImageReference,
    includeOriginal: boolean,
  ): Promise<ImagePreview | null>
  subscribe(listener: (snapshot: WorkspaceSnapshot) => void): () => void
}
