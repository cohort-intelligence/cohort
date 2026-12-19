import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron'

import { readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import { parse, stringify } from 'yaml'
import { teamSchema } from '../shared/contracts'
import {
  IPC,
  ipcEndpoints,
  parseIpcArgs,
  type IpcEndpointArgs,
  type IpcEndpointName,
  type IpcEndpointResult,
} from '../shared/ipc'

import { WorkspaceController } from './workspace/workspace-controller'
import { BRAND } from '../shared/brand'
import { requireTrustedSender } from './desktop-sender'
import { isPersonal, workspaceContexts } from '../shared/personal'
import type { TerminalManager } from './terminal/terminal-manager'

interface DesktopIPCOptions {
  controller: WorkspaceController
  terminals: TerminalManager
  terminalReady(): Promise<void>
  getWindow(): BrowserWindow | null
  rendererDocument: string
}

export function registerDesktopIPC({
  controller,
  terminals,
  terminalReady,
  getWindow,
  rendererDocument,
}: DesktopIPCOptions): void {
  const trustedSender = (event: Electron.IpcMainInvokeEvent): void =>
    requireTrustedSender(event, getWindow(), rendererDocument)

  const handleEndpoint = <Name extends IpcEndpointName>(
    name: Name,
    handler: (
      args: IpcEndpointArgs<Name>,
      event: Electron.IpcMainInvokeEvent,
    ) => IpcEndpointResult<Name> | Promise<IpcEndpointResult<Name>>,
    options?: { invalidArgsMessage?: string },
  ): void => {
    ipcMain.handle(ipcEndpoints[name].channel, (event, ...rawArgs: unknown[]) => {
      trustedSender(event)
      return handler(parseIpcArgs(name, rawArgs, options?.invalidArgsMessage), event)
    })
  }

  handleEndpoint('terminalAccessibility', () => app.isAccessibilitySupportEnabled())
  app.on('accessibility-support-changed', (_event, enabled) => {
    const window = getWindow()
    if (
      window &&
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      !window.webContents.isCrashed()
    )
      window.webContents.send(IPC.terminalAccessibility, enabled)
  })

  const validateImages = async (
    discussionId: string,
    images: { id: string; name: string }[],
  ): Promise<void> => {
    for (const image of images) {
      const { content } = await controller.readAttachment(discussionId, image.id)
      if (nativeImage.createFromDataURL(content).isEmpty())
        throw new Error(
          `${image.name} cannot be decoded as an image. Choose a valid PNG, JPEG or WebP file.`,
        )
    }
  }

  handleEndpoint('bootstrap', async () => {
    await terminalReady()
    return controller.snapshot()
  })
  handleEndpoint('checkForUpdates', () => controller.checkForUpdates())
  handleEndpoint('command', ([command]) => controller.command(command))
  handleEndpoint('openProject', async () => {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: 'Open a coding project',
      properties: ['openDirectory'],
    })
    return result.canceled ? controller.snapshot() : controller.openProject(result.filePaths[0]!)
  })
  handleEndpoint('connect', () => controller.connect())
  handleEndpoint('checkModelConnections', () => controller.checkModelConnections())
  handleEndpoint('listProviderModels', (args) => controller.listProviderModels(...args))
  handleEndpoint('saveProvider', ([profile]) => controller.saveProvider(profile), {
    invalidArgsMessage: 'Invalid Provider connection or environment variables.',
  })
  handleEndpoint('startModelLogin', ([provider]) =>
    controller.startModelLogin(provider, (url) => shell.openExternal(url)),
  )
  handleEndpoint('cancelModelLogin', ([provider]) => controller.cancelModelLogin(provider))
  handleEndpoint('signOutModel', ([provider]) => controller.signOutModel(provider))
  handleEndpoint('choosePluginDirectory', async () => {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: 'Choose a Skill or Skill collection',
      properties: ['openDirectory'],
    })
    return result.canceled ? null : result.filePaths[0]!
  })
  handleEndpoint('previewSkills', (args) => controller.previewSkills(...args))
  handleEndpoint('discoverToolImportSources', (args) =>
    controller.discoverToolImportSources(...args),
  )
  handleEndpoint('chooseToolImportSource', async ([selection]) => {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title:
        selection.kind === 'skill'
          ? 'Choose existing Skills'
          : 'Choose an existing MCP configuration',
      properties: selection.kind === 'skill' ? ['openDirectory'] : ['openFile'],
      ...(selection.kind === 'mcp'
        ? {
            filters: [
              { name: 'MCP configuration', extensions: ['json', 'jsonc', 'toml'] },
              { name: 'All files', extensions: ['*'] },
            ],
          }
        : {}),
    })
    return result.canceled
      ? null
      : controller.registerToolImportSource(selection, result.filePaths[0]!)
  })
  handleEndpoint('previewToolImport', (args) => controller.previewToolImport(...args))
  handleEndpoint('cancelToolImport', (args) => controller.cancelToolImport(...args))
  handleEndpoint('discardToolImportPreview', (args) => controller.discardToolImportPreview(...args))
  handleEndpoint('previewPluginUpdates', (args) => controller.previewPluginUpdates(...args))
  handleEndpoint('cancelPluginUpdate', (args) => controller.cancelPluginUpdate(...args))
  handleEndpoint('applyPluginUpdates', (args) => controller.applyPluginUpdates(...args))
  handleEndpoint('checkPlugin', (args) => controller.checkPlugin(...args))
  handleEndpoint('importTeam', async ([projectId]) => {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: 'Import Team Definition',
      properties: ['openFile'],
      filters: [{ name: 'Team Definition', extensions: ['json', 'yaml', 'yml'] }],
    })
    if (result.canceled) return controller.snapshot()
    if ((await stat(result.filePaths[0]!)).size > 256_000) {
      throw new Error('Team definitions are limited to 256 KB.')
    }
    const content = await readFile(result.filePaths[0]!, 'utf8')
    if (content.length > 256_000) throw new Error('Team definitions are limited to 256 KB.')
    const team = teamSchema.parse(parse(content))
    const confirm = await dialog.showMessageBox(getWindow()!, {
      type: 'warning',
      title: 'Import Team Definition',
      message: `Replace this project's team (${team.members.length} ${team.members.length === 1 ? 'Agent' : 'Agents'})?`,
      detail:
        'Custom model Providers receive conversation data and may use environment credentials. Enabled Plugins may execute local code or access remote services. Only import configurations you trust. Credentials must stay in environment variables, not in this file.',
      buttons: ['Cancel', 'Import trusted configuration'],
      defaultId: 0,
      cancelId: 0,
    })
    if (confirm.response !== 1) return controller.snapshot()
    return controller.command({ type: 'save-team', projectId, team, acknowledgePluginRisk: true })
  })
  handleEndpoint('exportTeam', async ([projectId]) => {
    const result = await dialog.showSaveDialog(getWindow()!, {
      title: 'Export Team Definition',
      defaultPath: `${BRAND.displayName}-team.yaml`,
      filters: [{ name: 'YAML', extensions: ['yaml'] }],
    })
    if (!result.canceled && result.filePath) {
      await writeFile(result.filePath, stringify(controller.team(projectId)), 'utf8')
    }
  })
  handleEndpoint('workbenchContext', (args) => controller.workbenchContext(...args))
  handleEndpoint('readWorkbenchFile', (args) => controller.readWorkbenchFile(...args))
  handleEndpoint('gitStatus', (args) => controller.gitStatus(...args))
  handleEndpoint('gitDiff', (args) => controller.gitDiff(...args))
  handleEndpoint('gitMutate', (args) => controller.mutateGit(...args))
  handleEndpoint('gitRemoteTargets', (args) => controller.gitRemoteTargets(...args))
  handleEndpoint('gitSendBranch', (args) => controller.gitSendBranch(...args))
  handleEndpoint('gitUpdateUpstream', (args) => controller.gitUpdateUpstream(...args))
  handleEndpoint('terminalPrepare', async (args, event) => {
    await terminalReady()
    return terminals.prepare(event.sender.id, ...args)
  })
  handleEndpoint('terminalStart', (args, event) => terminals.start(event.sender.id, ...args))
  handleEndpoint('terminalWrite', (args, event) => terminals.write(event.sender.id, ...args))
  handleEndpoint('terminalResize', (args, event) => terminals.resize(event.sender.id, ...args))
  handleEndpoint('terminalAcknowledge', (args, event) =>
    terminals.acknowledge(event.sender.id, ...args),
  )
  handleEndpoint('terminalClipboard', async ([id], event) => {
    terminals.info(event.sender.id, id)
    const text = await clipboard.readText()
    if (text.length > 2_000_000)
      throw new Error('Clipboard text is limited to 2 million characters.')
    return text
  })
  handleEndpoint('terminalClose', (args, event) => terminals.close(event.sender.id, ...args))
  handleEndpoint('openExternal', async ([value]) => {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Only HTTPS links without embedded credentials can be opened.')
    }
    const result = await dialog.showMessageBox(getWindow()!, {
      message: 'Open this link in your browser?',
      detail: url.href,
      buttons: ['Cancel', 'Open link'],
      defaultId: 0,
      cancelId: 0,
    })
    if (result.response === 1) await shell.openExternal(url.href)
  })
  handleEndpoint('copy', async ([text]) => {
    await clipboard.writeText(text)
  })
  handleEndpoint('chooseFiles', async ([discussionId, kind]) => {
    const snapshot = controller.snapshot()
    const discussion = snapshot.discussions.find((item) => item.id === discussionId)
    if (!discussion) throw new Error('This discussion is no longer available.')
    const project = workspaceContexts(snapshot).find((item) => item.id === discussion.projectId)
    if (!project) throw new Error('This project is no longer available.')
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: kind === 'images' ? 'Add images' : 'Add Context files',
      defaultPath: isPersonal(project) ? homedir() : (project.workspace?.path ?? project.path),
      properties: ['openFile', 'multiSelections'],
      ...(kind === 'images'
        ? { filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }
        : {}),
    })
    if (result.canceled) return { paths: [], attachments: [] }
    const selection = await controller.importSelectedFiles(discussionId, result.filePaths, kind)
    if (kind === 'images') await validateImages(discussionId, selection.attachments)
    return selection
  })
  handleEndpoint('importImages', async ([discussionId, uploads]) => {
    const images = await controller.importImages(discussionId, uploads)
    await validateImages(discussionId, images)
    return images
  })
  handleEndpoint('readAttachment', (args) => controller.readAttachment(...args))
  let confirmingImage = false
  handleEndpoint('readImagePreview', ([scope, reference, includeOriginal], event) =>
    controller.readImagePreview(
      scope,
      reference,
      includeOriginal,
      (original, width, height) => {
        const image = nativeImage.createFromDataURL(original)
        if (image.isEmpty()) throw new Error('This image could not be decoded.')
        return image.resize({ width, height }).toDataURL()
      },
      async (path, signal) => {
        trustedSender(event)
        if (confirmingImage) throw new Error('Finish the open image confirmation first.')
        confirmingImage = true
        try {
          const result = await dialog.showMessageBox(getWindow()!, {
            title: 'Preview local image',
            message: 'Open this local image?',
            detail: path,
            buttons: ['Cancel', 'Open image'],
            defaultId: 0,
            cancelId: 0,
            signal,
          })
          if (result.response !== 1) return false
          trustedSender(event)
          return true
        } finally {
          confirmingImage = false
        }
      },
    ),
  )
}
