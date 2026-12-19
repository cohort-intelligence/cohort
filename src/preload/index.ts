import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopBridge } from '../shared/contracts'
import {
  ipcEndpoints,
  ipcEvents,
  parseIpcArgs,
  type IpcEndpointInput,
  type IpcEndpointName,
  type IpcEndpointResult,
  type IpcEventName,
  type IpcEventPayload,
} from '../shared/ipc'
import { terminalFontFamilySchema } from '../shared/settings'

async function invokeEndpoint<Name extends IpcEndpointName>(
  name: Name,
  ...args: IpcEndpointInput<Name>
): Promise<IpcEndpointResult<Name>> {
  const endpoint = ipcEndpoints[name]
  const parsedArgs = parseIpcArgs(name, args)
  const response: unknown = await ipcRenderer.invoke(endpoint.channel, ...parsedArgs)
  return (endpoint.result ? endpoint.result.parse(response) : undefined) as IpcEndpointResult<Name>
}

function subscribeEvent<Name extends IpcEventName>(
  name: Name,
  listener: (payload: IpcEventPayload<Name>) => void,
): () => void {
  const event = ipcEvents[name]
  const handler = (_event: Electron.IpcRendererEvent, input: unknown): void => {
    listener(event.payload.parse(input) as IpcEventPayload<Name>)
  }
  ipcRenderer.on(event.channel, handler)
  return () => {
    ipcRenderer.removeListener(event.channel, handler)
  }
}

const bridge: DesktopBridge = {
  bootstrap: () => invokeEndpoint('bootstrap'),
  checkForUpdates: () => invokeEndpoint('checkForUpdates'),
  command: (command) => invokeEndpoint('command', command),
  openProject: () => invokeEndpoint('openProject'),
  connect: () => invokeEndpoint('connect'),
  checkModelConnections: () => invokeEndpoint('checkModelConnections'),
  listProviderModels: (provider) => invokeEndpoint('listProviderModels', provider),
  saveProvider: (profile) => invokeEndpoint('saveProvider', profile),
  startModelLogin: (provider) => invokeEndpoint('startModelLogin', provider),
  cancelModelLogin: (provider) => invokeEndpoint('cancelModelLogin', provider),
  signOutModel: (provider) => invokeEndpoint('signOutModel', provider),
  choosePluginDirectory: () => invokeEndpoint('choosePluginDirectory'),
  previewSkills: (source, setupId) => invokeEndpoint('previewSkills', source, setupId),
  discoverToolImportSources: (projectId) => invokeEndpoint('discoverToolImportSources', projectId),
  chooseToolImportSource: (selection) => invokeEndpoint('chooseToolImportSource', selection),
  previewToolImport: (request) => invokeEndpoint('previewToolImport', request),
  cancelToolImport: (requestId) => invokeEndpoint('cancelToolImport', requestId),
  discardToolImportPreview: (previewId) => invokeEndpoint('discardToolImportPreview', previewId),
  previewPluginUpdates: (request) => invokeEndpoint('previewPluginUpdates', request),
  cancelPluginUpdate: (requestId) => invokeEndpoint('cancelPluginUpdate', requestId),
  applyPluginUpdates: (requestId) => invokeEndpoint('applyPluginUpdates', requestId),
  checkPlugin: (input) => invokeEndpoint('checkPlugin', input),
  importTeam: (projectId) => invokeEndpoint('importTeam', projectId),
  exportTeam: (projectId) => invokeEndpoint('exportTeam', projectId),
  workbenchContext: (projectId) => invokeEndpoint('workbenchContext', projectId),
  readWorkbenchFile: (scope, path) => invokeEndpoint('readWorkbenchFile', scope, path),
  git: {
    status: (scope) => invokeEndpoint('gitStatus', scope),
    diff: (scope, selection, revision) => invokeEndpoint('gitDiff', scope, selection, revision),
    mutate: (scope, mutation) => invokeEndpoint('gitMutate', scope, mutation),
    remoteTargets: (scope, branch) => invokeEndpoint('gitRemoteTargets', scope, branch),
    sendBranch: (scope, request) => invokeEndpoint('gitSendBranch', scope, request),
    updateUpstream: (scope, request) => invokeEndpoint('gitUpdateUpstream', scope, request),
  },
  terminal: {
    listFontFamilies: async () => {
      const localFonts: Window & {
        queryLocalFonts?(): Promise<readonly { family: string }[]>
      } = window
      if (typeof localFonts.queryLocalFonts !== 'function')
        throw new Error('This device does not support listing installed fonts.')
      const fonts = await localFonts.queryLocalFonts()
      return [...new Set(fonts.map(({ family }) => terminalFontFamilySchema.parse(family)))].sort(
        (left, right) => left.localeCompare(right),
      )
    },
    screenReaderEnabled: () => invokeEndpoint('terminalAccessibility'),
    onScreenReaderChanged: (listener) => subscribeEvent('terminalAccessibility', listener),
    prepare: (scope, tabId) => invokeEndpoint('terminalPrepare', scope, tabId),
    start: (id, size) => invokeEndpoint('terminalStart', id, size),
    write: (id, data) => invokeEndpoint('terminalWrite', id, data),
    resize: (id, size) => invokeEndpoint('terminalResize', id, size),
    acknowledge: (id, sequence) => invokeEndpoint('terminalAcknowledge', id, sequence),
    readClipboard: (id) => invokeEndpoint('terminalClipboard', id),
    close: (id) => invokeEndpoint('terminalClose', id),
    subscribe: (listener) => subscribeEvent('terminalEvent', listener),
  },
  openExternal: (url) => invokeEndpoint('openExternal', url),
  copy: (text) => invokeEndpoint('copy', text),
  chooseFiles: (discussionId, kind) => invokeEndpoint('chooseFiles', discussionId, kind),
  importImages: (discussionId, files) => invokeEndpoint('importImages', discussionId, files),
  readAttachment: (discussionId, attachmentId) =>
    invokeEndpoint('readAttachment', discussionId, attachmentId),
  readImagePreview: async (scope, reference, includeOriginal) => {
    if (includeOriginal && !navigator.userActivation.isActive)
      throw new Error('Select the image to open its preview.')
    return invokeEndpoint('readImagePreview', scope, reference, includeOriginal)
  },
  subscribe: (listener) => subscribeEvent('snapshot', listener),
}

document.addEventListener(
  'DOMContentLoaded',
  () => {
    document.documentElement.dataset.platform = process.platform
  },
  { once: true },
)

contextBridge.exposeInMainWorld('cohort', bridge)
