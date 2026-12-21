import { registerDesktopIPC } from './desktop-ipc'
import { app, BrowserWindow, dialog, nativeTheme, type Tray } from 'electron'
import { mkdirSync } from 'node:fs'
import { release } from 'node:os'

import { dirname, join } from 'node:path'

import { fileURLToPath, pathToFileURL } from 'node:url'

import { errorMessage } from '../shared/contracts'
import { IPC } from '../shared/ipc'
import { protectOutput, writeDiagnostic } from './diagnostics'
import { isRendererDocument } from './desktop-sender'
import { createDesktopTray } from './desktop-tray'
import { runtimeEnvironment } from './agents/runtime/environment'
import { WorkspaceController } from './workspace/workspace-controller'
import { BRAND, PRODUCT_LINKS } from '../shared/brand'
import type { AppInfo } from '../shared/app-updates'
import { AppUpdateService } from './updates/app-updates'
import { windowAppearanceOptions } from './window-appearance'
import { TerminalManager } from './terminal/terminal-manager'

const here = dirname(fileURLToPath(import.meta.url))
const iconPath = fileURLToPath(new URL('../../resources/branding/icon.png', import.meta.url))
const windowIconPath = fileURLToPath(
  new URL(
    `../../resources/branding/icon.${process.platform === 'win32' ? 'ico' : 'png'}`,
    import.meta.url,
  ),
)
let window: BrowserWindow | null = null
let tray: Tray | null = null
let controller: WorkspaceController
let terminals: TerminalManager
let terminalCleanup = Promise.resolve()
let quitting = false
let shutdown: Promise<void> | null = null
let quitDecision: Promise<void> | null = null

const dataOverride = process.env.COHORT_DATA_DIR
const headless = Boolean(dataOverride) && process.env.COHORT_TEST_HEADLESS === '1'
const skipQuitConfirmation =
  Boolean(dataOverride) && process.env.COHORT_SKIP_QUIT_CONFIRMATION === '1'
if (dataOverride) app.setPath('userData', dataOverride)
else if (app.isPackaged) {
  const directory = join(app.getPath('appData'), BRAND.dataDirectoryName)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  app.setPath('userData', directory)
}
Object.assign(process.env, runtimeEnvironment())
const rendererURL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const rendererFile = join(here, '../renderer/index.html')
const rendererDocument = rendererURL ?? pathToFileURL(rendererFile).href
const dataDirectory = app.getPath('userData')
app.setPath('userData', dataDirectory)
// Electron uses the macOS app name to find the existing safeStorage Keychain item.
app.setName(
  process.platform === 'darwin' ? (app.isPackaged ? 'Cohort' : 'Cohort Dev') : BRAND.displayName,
)
if (process.platform === 'win32') app.setAppUserModelId(BRAND.appId)
protectOutput(process.stdout, dataDirectory)
protectOutput(process.stderr, dataDirectory)

function showWindow(): void {
  if (headless || !window || window.isDestroyed() || quitting) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function hideWindow(): void {
  if (window && !window.isDestroyed() && !quitting) window.hide()
}

async function requestQuit(): Promise<void> {
  if (quitDecision) return quitDecision
  quitDecision = finishQuit()
  try {
    await quitDecision
  } finally {
    quitDecision = null
  }
}

async function finishQuit(): Promise<void> {
  if (shutdown) return shutdown
  const terminalCount = terminals.runningCount()
  if (!skipQuitConfirmation && (controller.hasActiveWork() || terminalCount > 0)) {
    showWindow()
    const result = await dialog.showMessageBox(window!, {
      type: 'warning',
      message: `Stop active work and quit ${BRAND.displayName}?`,
      detail: `Stopping does not roll back edits in isolated task folders or source patches that have begun applying. Discussions, task evidence and interrupted state will be retained.${terminalCount ? `\n\n${terminalCount} running terminal${terminalCount === 1 ? '' : 's'} and their child processes will be stopped. Terminal output is not saved.` : ''}`,
      buttons: ['Keep working', 'Stop and quit'],
      defaultId: 0,
      cancelId: 0,
    })
    if (result.response !== 1) return
  }
  shutdown = (async () => {
    await terminals.shutdown()
    await controller.shutdown()
  })()
  try {
    await shutdown
    quitting = true
    app.quit()
  } catch (error) {
    shutdown = null
    writeDiagnostic(dataDirectory, `${BRAND.displayName} shutdown failed.`, error)
    showWindow()
    await dialog.showMessageBox(window!, {
      type: 'error',
      message: `${BRAND.displayName} could not stop cleanly. Choose Quit ${BRAND.displayName} from the tray menu to retry.`,
      detail: `${errorMessage(error)}\n\nClosing does not delete discussion history or task evidence.`,
    })
  }
}

app.on('before-quit', (event) => {
  if (!quitting && controller) {
    event.preventDefault()
    void requestQuit()
  }
})
app.on('window-all-closed', () => {
  if (!tray) app.quit()
})
app.on('activate', showWindow)
app.on('second-instance', showWindow)
app.on('will-quit', () => {
  tray?.destroy()
  tray = null
})

if (!app.requestSingleInstanceLock()) {
  quitting = true
  app.quit()
} else {
  void app
    .whenReady()
    .then(async () => {
      if (process.platform === 'darwin') {
        app.dock?.setIcon(iconPath)
        app.setAboutPanelOptions({ applicationName: BRAND.displayName })
      }
      const { repositoryUrl, releasesUrl, issuesUrl, licenseUrl, license } = PRODUCT_LINKS
      const info: AppInfo = {
        name: BRAND.displayName,
        version: app.getVersion(),
        packaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        chromium: process.versions.chrome,
        node: process.versions.node,
        osRelease: release(),
        repositoryUrl,
        releasesUrl,
        issuesUrl,
        licenseUrl,
        license,
      }
      const updates = new AppUpdateService({
        info,
        onDiagnostic: (message, error) => writeDiagnostic(dataDirectory, message, error),
      })
      controller = new WorkspaceController(
        dataDirectory,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        updates,
      )
      terminals = new TerminalManager({
        resolve: (scope) => controller.resolveTerminalScope(scope),
        emit: (owner, event) => {
          if (
            window &&
            !window.isDestroyed() &&
            !window.webContents.isDestroyed() &&
            !window.webContents.isCrashed() &&
            window.webContents.id === owner
          )
            window.webContents.send(IPC.terminalEvent, event)
        },
        report: (message, error) => writeDiagnostic(dataDirectory, message, error),
      })
      const initialSnapshot = await controller.initialize()
      if (initialSnapshot.storageError)
        dialog.showErrorBox('Workspace history could not be loaded', initialSnapshot.storageError)
      const project = process.env.COHORT_PROJECT_DIR
      if (project && !initialSnapshot.storageError) await controller.openProject(project)
      registerDesktopIPC({
        controller,
        terminals,
        terminalReady: async () => {
          await terminalCleanup
          if (window && !window.isDestroyed()) terminals.allowOwner(window.webContents.id)
        },
        getWindow: () => window,
        rendererDocument,
      })
      nativeTheme.themeSource = initialSnapshot.settings?.global.appearance ?? 'system'
      let reduceTransparency = initialSnapshot.settings?.global.reduceTransparency ?? false
      const appearanceOptions = () =>
        windowAppearanceOptions({
          platform: process.platform,
          dark: nativeTheme.shouldUseDarkColors,
          reducedTransparency:
            reduceTransparency ||
            nativeTheme.prefersReducedTransparency ||
            nativeTheme.shouldUseHighContrastColors,
          windowsBuild: Number(release().split('.')[2]),
        })
      window = new BrowserWindow({
        show: false,
        width: 1380,
        height: 900,
        minWidth: 900,
        minHeight: 620,
        title: BRAND.displayName,
        icon: windowIconPath,
        ...appearanceOptions(),
        autoHideMenuBar: true,
        webPreferences: {
          backgroundThrottling: !headless,
          preload: join(here, '../preload/index.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
        },
      })
      const updateAppearance = (): void => {
        if (!window || window.isDestroyed()) return
        const options = appearanceOptions()
        window.setBackgroundColor(options.backgroundColor)
        if (options.titleBarOverlay) window.setTitleBarOverlay(options.titleBarOverlay)
        if (options.backgroundMaterial) window.setBackgroundMaterial(options.backgroundMaterial)
        if (process.platform === 'darwin') window.setVibrancy(options.vibrancy ?? null)
      }
      nativeTheme.on('updated', updateAppearance)
      window.on('closed', () => nativeTheme.removeListener('updated', updateAppearance))
      if (!headless) window.once('ready-to-show', () => window?.show())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', (event) => event.preventDefault())
      window.webContents.on('will-redirect', (event) => event.preventDefault())
      window.webContents.on('will-attach-webview', (event) => event.preventDefault())
      const allowsLocalFonts = (
        contents: Electron.WebContents | null,
        permission: string,
        details: { isMainFrame: boolean; requestingUrl?: string },
      ): boolean =>
        permission === 'local-fonts' &&
        contents !== null &&
        contents === window?.webContents &&
        details.isMainFrame &&
        details.requestingUrl !== undefined &&
        isRendererDocument(details.requestingUrl, rendererDocument)
      window.webContents.session.setPermissionRequestHandler(
        (contents, permission, callback, details) =>
          callback(allowsLocalFonts(contents, permission, details)),
      )
      window.webContents.session.setPermissionCheckHandler(
        (contents, permission, _origin, details) => allowsLocalFonts(contents, permission, details),
      )
      const terminalOwner = window.webContents.id
      const releaseTerminals = (): void => {
        terminalCleanup = terminals.closeOwner(terminalOwner)
        void terminalCleanup.catch((error: unknown) => {
          writeDiagnostic(dataDirectory, 'Renderer terminal cleanup failed.', error)
          dialog.showErrorBox(
            'Terminals could not stop',
            `${errorMessage(error)}\n\nQuit ${BRAND.displayName} from the tray to retry cleanup.`,
          )
        })
      }
      window.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) releaseTerminals()
      })
      window.webContents.on('destroyed', releaseTerminals)
      window.webContents.on('render-process-gone', (_event, details) => {
        releaseTerminals()
        writeDiagnostic(dataDirectory, `${BRAND.displayName} renderer stopped.`, details.reason)
        dialog.showErrorBox(
          `${BRAND.displayName} renderer stopped`,
          `${details.reason}. Restart ${BRAND.displayName} to restore saved discussions.`,
        )
      })
      controller.subscribe((snapshot) => {
        if (window && !window.isDestroyed()) {
          const appearance = snapshot.settings?.global.appearance ?? 'system'
          const nextReduceTransparency = snapshot.settings?.global.reduceTransparency ?? false
          if (
            nativeTheme.themeSource !== appearance ||
            reduceTransparency !== nextReduceTransparency
          ) {
            reduceTransparency = nextReduceTransparency
            if (nativeTheme.themeSource !== appearance) nativeTheme.themeSource = appearance
            updateAppearance()
          }
          if (!window.webContents.isDestroyed() && !window.webContents.isCrashed())
            window.webContents.send(IPC.snapshot, snapshot)
        }
      })
      tray = createDesktopTray({
        show: showWindow,
        hide: hideWindow,
        quit: () => void requestQuit(),
      })
      window.on('close', (event) => {
        if (!quitting) {
          event.preventDefault()
          hideWindow()
        }
      })
      window.on('minimize', hideWindow)
      if (rendererURL) await window.loadURL(rendererURL)
      else await window.loadFile(rendererFile)
    })
    .catch((error: unknown) => {
      writeDiagnostic(dataDirectory, `${BRAND.displayName} initialization failed.`, error)
      dialog.showErrorBox(`${BRAND.displayName} could not start`, errorMessage(error))
      quitting = true
      app.quit()
    })
}
