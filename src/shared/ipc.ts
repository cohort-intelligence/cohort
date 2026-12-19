import { z } from 'zod'
import { commandSchema, snapshotSchema } from './contracts'
import { pluginSchema } from './team-model'
import {
  pluginCheckSchema,
  pluginCredentialsSchema,
  skillImportPreviewSchema,
  skillImportSourceSchema,
} from './plugin-library'
import {
  ATTACHMENT_LIMITS,
  attachmentIdSchema,
  attachmentPreviewSchema,
  attachmentSchema,
  fileSelectionSchema,
  imageUploadSchema,
} from './attachments'
import { imagePreviewSchema, imagePreviewScopeSchema, imageReferenceSchema } from './image-preview'
import {
  toolImportCatalogueSchema,
  toolImportPreviewSchema,
  toolImportRequestSchema,
  toolImportSelectionSchema,
  toolImportSourceSchema,
} from './tool-import'
import {
  pluginUpdatePreviewSchema,
  pluginUpdateRequestSchema,
  pluginUpdateResultsSchema,
} from './plugin-updates'
import { modelProviderSchema, nativeModelProviderKindSchema } from './model-provider'
import { providerProfileInputSchema, providerProfileSchema } from './provider-profiles'
import {
  workbenchContextSchema,
  workbenchFileSchema,
  workbenchScopeSchema,
  workbenchTabIdSchema,
} from './workbench'
import {
  TERMINAL_LIMITS,
  terminalEventSchema,
  terminalInfoSchema,
  terminalSizeSchema,
} from './terminal'
import {
  gitDiffSchema,
  gitMutationSchema,
  gitSelectionSchema,
  gitSnapshotSchema,
} from './git-diffs'
import {
  gitRemoteBranchSchema,
  gitRemoteRequestSchema,
  gitRemoteResultSchema,
  gitRemotePlanSchema,
  gitUpstreamRequestSchema,
  gitUpstreamResultSchema,
} from './git-remote'

export const IPC = {
  bootstrap: 'cohort:bootstrap',
  checkForUpdates: 'cohort:check-for-updates',
  command: 'cohort:command',
  openProject: 'cohort:open-project',
  connect: 'cohort:connect',
  checkModelConnections: 'cohort:check-model-connections',
  listProviderModels: 'cohort:list-provider-models',
  saveProvider: 'cohort:save-provider',
  startModelLogin: 'cohort:start-model-login',
  cancelModelLogin: 'cohort:cancel-model-login',
  signOutModel: 'cohort:sign-out-model',
  importTeam: 'cohort:import-team',
  exportTeam: 'cohort:export-team',
  workbenchContext: 'cohort:workbench-context',
  readWorkbenchFile: 'cohort:read-workbench-file',
  gitStatus: 'cohort:git-status',
  gitDiff: 'cohort:git-diff',
  gitMutate: 'cohort:git-mutate',
  gitRemoteTargets: 'cohort:git-remote-targets',
  gitSendBranch: 'cohort:git-send-branch',
  gitUpdateUpstream: 'cohort:git-update-upstream',
  terminalAccessibility: 'cohort:terminal-accessibility',
  terminalPrepare: 'cohort:terminal-prepare',
  terminalStart: 'cohort:terminal-start',
  terminalWrite: 'cohort:terminal-write',
  terminalResize: 'cohort:terminal-resize',
  terminalAcknowledge: 'cohort:terminal-acknowledge',
  terminalClipboard: 'cohort:terminal-clipboard',
  terminalClose: 'cohort:terminal-close',
  terminalEvent: 'cohort:terminal-event',
  openExternal: 'cohort:open-external',
  copy: 'cohort:copy',
  chooseFiles: 'cohort:choose-files',
  importImages: 'cohort:import-images',
  readAttachment: 'cohort:read-attachment',
  readImagePreview: 'cohort:read-image-preview',
  snapshot: 'cohort:snapshot',
  choosePluginDirectory: 'cohort:choose-plugin-directory',
  previewSkills: 'cohort:preview-skills',
  discoverToolImportSources: 'cohort:discover-tool-import-sources',
  chooseToolImportSource: 'cohort:choose-tool-import-source',
  previewToolImport: 'cohort:preview-tool-import',
  cancelToolImport: 'cohort:cancel-tool-import',
  discardToolImportPreview: 'cohort:discard-tool-import-preview',
  checkPlugin: 'cohort:check-plugin',
  previewPluginUpdates: 'cohort:preview-plugin-updates',
  cancelPluginUpdate: 'cohort:cancel-plugin-update',
  applyPluginUpdates: 'cohort:apply-plugin-updates',
} as const

const identifier = z.string().min(1).max(160)
const path = z.string().min(1).max(4096)
export const ipcArguments = {
  bootstrap: z.tuple([]),
  checkForUpdates: z.tuple([]),
  choosePluginDirectory: z.tuple([]),
  previewSkills: z.tuple([skillImportSourceSchema, identifier.optional()]),
  discoverToolImportSources: z.tuple([identifier.optional()]),
  chooseToolImportSource: z.tuple([toolImportSelectionSchema]),
  previewToolImport: z.tuple([toolImportRequestSchema]),
  cancelToolImport: z.tuple([z.string().uuid()]),
  discardToolImportPreview: z.tuple([z.string().uuid()]),
  previewPluginUpdates: z.tuple([pluginUpdateRequestSchema]),
  cancelPluginUpdate: z.tuple([z.string().uuid()]),
  applyPluginUpdates: z.tuple([z.string().uuid()]),
  checkPlugin: z.tuple([
    z.object({ plugin: pluginSchema, credentials: pluginCredentialsSchema.optional() }).strict(),
  ]),
  command: z.tuple([commandSchema]),
  openProject: z.tuple([]),
  connect: z.tuple([]),
  checkModelConnections: z.tuple([]),
  listProviderModels: z.tuple([modelProviderSchema]),
  saveProvider: z.tuple([providerProfileInputSchema]),
  startModelLogin: z.tuple([nativeModelProviderKindSchema]),
  cancelModelLogin: z.tuple([nativeModelProviderKindSchema]),
  signOutModel: z.tuple([nativeModelProviderKindSchema]),
  importTeam: z.tuple([identifier]),
  exportTeam: z.tuple([identifier]),
  workbenchContext: z.tuple([identifier]),
  readWorkbenchFile: z.tuple([workbenchScopeSchema, path]),
  gitStatus: z.tuple([workbenchScopeSchema]),
  gitDiff: z.tuple([workbenchScopeSchema, gitSelectionSchema, z.string().length(64)]),
  gitMutate: z.tuple([workbenchScopeSchema, gitMutationSchema]),
  gitRemoteTargets: z.tuple([workbenchScopeSchema, gitRemoteBranchSchema]),
  gitSendBranch: z.tuple([workbenchScopeSchema, gitRemoteRequestSchema]),
  gitUpdateUpstream: z.tuple([workbenchScopeSchema, gitUpstreamRequestSchema]),
  terminalAccessibility: z.tuple([]),
  terminalPrepare: z.tuple([workbenchScopeSchema, workbenchTabIdSchema]),
  terminalStart: z.tuple([z.string().uuid(), terminalSizeSchema]),
  terminalWrite: z.tuple([z.string().uuid(), z.string().min(1).max(TERMINAL_LIMITS.chunkBytes)]),
  terminalResize: z.tuple([z.string().uuid(), terminalSizeSchema]),
  terminalAcknowledge: z.tuple([
    z.string().uuid(),
    z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ]),
  terminalClipboard: z.tuple([z.string().uuid()]),
  terminalClose: z.tuple([z.string().uuid()]),
  openExternal: z.tuple([z.string().url().max(4096)]),
  copy: z.tuple([z.string().max(2_000_000)]),
  chooseFiles: z.tuple([identifier, z.enum(['context', 'images'])]),
  importImages: z.tuple([
    identifier,
    z.array(imageUploadSchema).min(1).max(ATTACHMENT_LIMITS.count),
  ]),
  readAttachment: z.tuple([identifier, attachmentIdSchema]),
  readImagePreview: z.tuple([imagePreviewScopeSchema, imageReferenceSchema, z.boolean()]),
}

interface IpcEndpointDefinition {
  readonly channel: (typeof IPC)[keyof typeof IPC]
  readonly args: z.ZodType
  readonly result: z.ZodType | undefined
  readonly invalidArgsMessage?: string
}

export const ipcEndpoints = {
  bootstrap: { channel: IPC.bootstrap, args: ipcArguments.bootstrap, result: snapshotSchema },
  checkForUpdates: {
    channel: IPC.checkForUpdates,
    args: ipcArguments.checkForUpdates,
    result: snapshotSchema,
  },
  choosePluginDirectory: {
    channel: IPC.choosePluginDirectory,
    args: ipcArguments.choosePluginDirectory,
    result: z.string().nullable(),
  },
  previewSkills: {
    channel: IPC.previewSkills,
    args: ipcArguments.previewSkills,
    result: skillImportPreviewSchema,
  },
  discoverToolImportSources: {
    channel: IPC.discoverToolImportSources,
    args: ipcArguments.discoverToolImportSources,
    result: toolImportCatalogueSchema,
  },
  chooseToolImportSource: {
    channel: IPC.chooseToolImportSource,
    args: ipcArguments.chooseToolImportSource,
    result: toolImportSourceSchema.nullable(),
  },
  previewToolImport: {
    channel: IPC.previewToolImport,
    args: ipcArguments.previewToolImport,
    result: toolImportPreviewSchema,
  },
  cancelToolImport: {
    channel: IPC.cancelToolImport,
    args: ipcArguments.cancelToolImport,
    result: undefined,
  },
  discardToolImportPreview: {
    channel: IPC.discardToolImportPreview,
    args: ipcArguments.discardToolImportPreview,
    result: undefined,
  },
  previewPluginUpdates: {
    channel: IPC.previewPluginUpdates,
    args: ipcArguments.previewPluginUpdates,
    result: pluginUpdatePreviewSchema,
  },
  cancelPluginUpdate: {
    channel: IPC.cancelPluginUpdate,
    args: ipcArguments.cancelPluginUpdate,
    result: undefined,
  },
  applyPluginUpdates: {
    channel: IPC.applyPluginUpdates,
    args: ipcArguments.applyPluginUpdates,
    result: pluginUpdateResultsSchema,
  },
  checkPlugin: {
    channel: IPC.checkPlugin,
    args: ipcArguments.checkPlugin,
    result: pluginCheckSchema,
  },
  command: { channel: IPC.command, args: ipcArguments.command, result: snapshotSchema },
  openProject: { channel: IPC.openProject, args: ipcArguments.openProject, result: snapshotSchema },
  connect: { channel: IPC.connect, args: ipcArguments.connect, result: snapshotSchema },
  checkModelConnections: {
    channel: IPC.checkModelConnections,
    args: ipcArguments.checkModelConnections,
    result: snapshotSchema,
  },
  listProviderModels: {
    channel: IPC.listProviderModels,
    args: ipcArguments.listProviderModels,
    result: snapshotSchema,
  },
  saveProvider: {
    channel: IPC.saveProvider,
    args: ipcArguments.saveProvider,
    result: z.object({ profile: providerProfileSchema, snapshot: snapshotSchema }).strict(),
    invalidArgsMessage: 'Invalid Provider connection or environment variables.',
  },
  startModelLogin: {
    channel: IPC.startModelLogin,
    args: ipcArguments.startModelLogin,
    result: snapshotSchema,
  },
  cancelModelLogin: {
    channel: IPC.cancelModelLogin,
    args: ipcArguments.cancelModelLogin,
    result: snapshotSchema,
  },
  signOutModel: {
    channel: IPC.signOutModel,
    args: ipcArguments.signOutModel,
    result: snapshotSchema,
  },
  importTeam: { channel: IPC.importTeam, args: ipcArguments.importTeam, result: snapshotSchema },
  exportTeam: { channel: IPC.exportTeam, args: ipcArguments.exportTeam, result: undefined },
  workbenchContext: {
    channel: IPC.workbenchContext,
    args: ipcArguments.workbenchContext,
    result: workbenchContextSchema,
  },
  readWorkbenchFile: {
    channel: IPC.readWorkbenchFile,
    args: ipcArguments.readWorkbenchFile,
    result: workbenchFileSchema,
  },
  gitStatus: { channel: IPC.gitStatus, args: ipcArguments.gitStatus, result: gitSnapshotSchema },
  gitDiff: { channel: IPC.gitDiff, args: ipcArguments.gitDiff, result: gitDiffSchema },
  gitMutate: { channel: IPC.gitMutate, args: ipcArguments.gitMutate, result: undefined },
  gitRemoteTargets: {
    channel: IPC.gitRemoteTargets,
    args: ipcArguments.gitRemoteTargets,
    result: gitRemotePlanSchema,
  },
  gitSendBranch: {
    channel: IPC.gitSendBranch,
    args: ipcArguments.gitSendBranch,
    result: gitRemoteResultSchema,
  },
  gitUpdateUpstream: {
    channel: IPC.gitUpdateUpstream,
    args: ipcArguments.gitUpdateUpstream,
    result: gitUpstreamResultSchema,
  },
  terminalAccessibility: {
    channel: IPC.terminalAccessibility,
    args: ipcArguments.terminalAccessibility,
    result: z.boolean(),
  },
  terminalPrepare: {
    channel: IPC.terminalPrepare,
    args: ipcArguments.terminalPrepare,
    result: terminalInfoSchema,
  },
  terminalStart: {
    channel: IPC.terminalStart,
    args: ipcArguments.terminalStart,
    result: terminalInfoSchema,
  },
  terminalWrite: {
    channel: IPC.terminalWrite,
    args: ipcArguments.terminalWrite,
    result: undefined,
  },
  terminalResize: {
    channel: IPC.terminalResize,
    args: ipcArguments.terminalResize,
    result: undefined,
  },
  terminalAcknowledge: {
    channel: IPC.terminalAcknowledge,
    args: ipcArguments.terminalAcknowledge,
    result: undefined,
  },
  terminalClipboard: {
    channel: IPC.terminalClipboard,
    args: ipcArguments.terminalClipboard,
    result: z.string().max(2_000_000),
  },
  terminalClose: {
    channel: IPC.terminalClose,
    args: ipcArguments.terminalClose,
    result: undefined,
  },
  openExternal: { channel: IPC.openExternal, args: ipcArguments.openExternal, result: undefined },
  copy: { channel: IPC.copy, args: ipcArguments.copy, result: undefined },
  chooseFiles: {
    channel: IPC.chooseFiles,
    args: ipcArguments.chooseFiles,
    result: fileSelectionSchema,
  },
  importImages: {
    channel: IPC.importImages,
    args: ipcArguments.importImages,
    result: attachmentSchema.array(),
  },
  readAttachment: {
    channel: IPC.readAttachment,
    args: ipcArguments.readAttachment,
    result: attachmentPreviewSchema,
  },
  readImagePreview: {
    channel: IPC.readImagePreview,
    args: ipcArguments.readImagePreview,
    result: imagePreviewSchema.nullable(),
  },
} as const satisfies Record<keyof typeof ipcArguments, IpcEndpointDefinition>

export type IpcEndpointName = keyof typeof ipcEndpoints
export type IpcEndpointArgs<Name extends IpcEndpointName> = z.output<
  (typeof ipcEndpoints)[Name]['args']
>
export type IpcEndpointInput<Name extends IpcEndpointName> = z.input<
  (typeof ipcEndpoints)[Name]['args']
>
export type IpcEndpointResult<Name extends IpcEndpointName> =
  (typeof ipcEndpoints)[Name]['result'] extends z.ZodType
    ? z.output<(typeof ipcEndpoints)[Name]['result']>
    : void

interface IpcEventDefinition {
  readonly channel: (typeof IPC)[keyof typeof IPC]
  readonly payload: z.ZodType
}

export const ipcEvents = {
  snapshot: { channel: IPC.snapshot, payload: snapshotSchema },
  terminalEvent: { channel: IPC.terminalEvent, payload: terminalEventSchema },
  terminalAccessibility: { channel: IPC.terminalAccessibility, payload: z.boolean() },
} as const satisfies Record<string, IpcEventDefinition>

export type IpcEventName = keyof typeof ipcEvents
export type IpcEventPayload<Name extends IpcEventName> = z.output<
  (typeof ipcEvents)[Name]['payload']
>

export function parseIpcArgs<Name extends IpcEndpointName>(
  name: Name,
  rawArgs: unknown[],
  invalidArgsMessage?: string,
): IpcEndpointArgs<Name> {
  const endpoint = ipcEndpoints[name]
  const message =
    invalidArgsMessage ??
    ('invalidArgsMessage' in endpoint ? endpoint.invalidArgsMessage : undefined)
  if (message) {
    const parsed = endpoint.args.safeParse(rawArgs)
    if (!parsed.success) throw new Error(message)
    return parsed.data as IpcEndpointArgs<Name>
  }
  return endpoint.args.parse(rawArgs) as IpcEndpointArgs<Name>
}
