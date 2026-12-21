import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow, ipcMain } from 'electron'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '../../src/shared/ipc'
import type { WorkspaceSnapshot } from '../../src/shared/contracts'
import type { WorkspaceController } from '../../src/main/workspace/workspace-controller'
import { PERSONAL_SPACE_ID, personalProject } from '../../src/shared/personal'
import { snapshotFixture } from '../support/renderer'
import { BRAND } from '../../src/shared/brand'

interface QuitEvent {
  preventDefault(): void
}
interface TrayActions {
  show(): void
  hide(): void
  quit(): void
}

const mocks = vi.hoisted(() => {
  const appEvents = new Map<string, (event: QuitEvent) => void>()
  const windowEvents = new Map<string, (event: QuitEvent) => void>()
  const themeEvents = new Map<string, () => void>()
  const rendererEvents = new Map<string, (...args: unknown[]) => void>()
  return {
    appEvents,
    windowEvents,
    themeEvents,
    rendererEvents,
    nativeTheme: {
      themeSource: 'system',
      systemDark: false,
      get shouldUseDarkColors() {
        return this.themeSource === 'dark' || (this.themeSource === 'system' && this.systemDark)
      },
      prefersReducedTransparency: false,
      shouldUseHighContrastColors: false,
      on: vi.fn((event: string, listener: () => void) => {
        themeEvents.set(event, listener)
      }),
      removeListener: vi.fn(),
    },
    app: {
      isPackaged: false,
      getPath: vi.fn(() => '/cohort-data'),
      getVersion: vi.fn(() => '0.0.1'),
      setPath: vi.fn(),
      setName: vi.fn(),
      setAboutPanelOptions: vi.fn(),
      setAppUserModelId: vi.fn(),
      on: vi.fn((event: string, listener: (event: QuitEvent) => void) => {
        appEvents.set(event, listener)
      }),
      requestSingleInstanceLock: vi.fn(() => true),
      whenReady: vi.fn(async () => {}),
      quit: vi.fn(),
    },
    window: {
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      hide: vi.fn(),
      focus: vi.fn(),
      setBackgroundColor: vi.fn(),
      setBackgroundMaterial: vi.fn(),
      setTitleBarOverlay: vi.fn(),
      setVibrancy: vi.fn(),
      once: vi.fn(),
      on: vi.fn((event: string, listener: (event: QuitEvent) => void) => {
        windowEvents.set(event, listener)
      }),
      loadURL: vi.fn(async () => {}),
      loadFile: vi.fn(async () => {}),
      webContents: {
        id: 1,
        isDestroyed: vi.fn(() => false),
        isCrashed: vi.fn(() => false),
        mainFrame: { url: '' },
        setWindowOpenHandler: vi.fn(),
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          rendererEvents.set(event, listener)
        }),
        send: vi.fn(),
        session: {
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
        },
      },
    },
    controller: {
      initialize: vi.fn<() => Promise<WorkspaceSnapshot>>(),
      snapshot: vi.fn<WorkspaceController['snapshot']>(),
      checkForUpdates: vi.fn<WorkspaceController['checkForUpdates']>(),
      importSelectedFiles: vi.fn<WorkspaceController['importSelectedFiles']>(),
      readAttachment: vi.fn<WorkspaceController['readAttachment']>(),
      openProject: vi.fn(),
      saveProvider: vi.fn(),
      subscribe: vi.fn<(listener: (snapshot: WorkspaceSnapshot) => void) => void>(),
      checkModelConnections: vi.fn<() => Promise<WorkspaceSnapshot>>(),
      hasActiveWork: vi.fn(() => false),
      shutdown: vi.fn<() => Promise<void>>(),
    },
    terminals: {
      runningCount: vi.fn(() => 0),
      hasDirectory: vi.fn(() => false),
      closeOwner: vi.fn<() => Promise<void>>(),
      allowOwner: vi.fn(),
      shutdown: vi.fn<() => Promise<void>>(),
    },
    tray: { destroy: vi.fn() },
    createTray: vi.fn<(actions: TrayActions) => { destroy(): void }>(),
    dialog: {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
      showMessageBox: vi.fn(async () => ({ response: 0 })),
      showErrorBox: vi.fn(),
    },
    nativeImage: {
      createFromDataURL: vi.fn(() => ({ isEmpty: () => false })),
    },
    diagnostic: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: vi.fn(function () {
    return mocks.window
  }),
  clipboard: {},
  dialog: mocks.dialog,
  ipcMain: { handle: vi.fn() },
  nativeImage: mocks.nativeImage,
  nativeTheme: mocks.nativeTheme,
  shell: {},
}))
vi.mock('../../src/main/workspace/workspace-controller', () => ({
  WorkspaceController: vi.fn(function () {
    return mocks.controller
  }),
}))
vi.mock('../../src/main/terminal/terminal-manager', () => ({
  TerminalManager: vi.fn(function () {
    return mocks.terminals
  }),
}))
vi.mock('../../src/main/agents/runtime/environment', () => ({ runtimeEnvironment: () => ({}) }))
vi.mock('../../src/main/diagnostics', () => ({
  protectOutput: vi.fn(),
  writeDiagnostic: mocks.diagnostic,
}))
vi.mock('../../src/main/desktop-tray', () => ({ createDesktopTray: mocks.createTray }))

function appEvent(name: string): QuitEvent {
  const event = { preventDefault: vi.fn() }
  const listener = mocks.appEvents.get(name)
  if (!listener) throw new Error(`Missing app listener: ${name}`)
  listener(event)
  return event
}

function windowEvent(name: string): QuitEvent {
  const event = { preventDefault: vi.fn() }
  const listener = mocks.windowEvents.get(name)
  if (!listener) throw new Error(`Missing window listener: ${name}`)
  listener(event)
  return event
}

async function launch(): Promise<TrayActions> {
  await import('../../src/main/index')
  await vi.waitFor(() => expect(mocks.window.loadFile).toHaveBeenCalledOnce())
  return mocks.createTray.mock.calls[0]![0]
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mocks.appEvents.clear()
  mocks.windowEvents.clear()
  mocks.themeEvents.clear()
  mocks.rendererEvents.clear()
  mocks.nativeTheme.themeSource = 'system'
  mocks.nativeTheme.systemDark = false
  mocks.nativeTheme.prefersReducedTransparency = false
  mocks.nativeTheme.shouldUseHighContrastColors = false
  mocks.app.isPackaged = false
  mocks.app.requestSingleInstanceLock.mockReturnValue(true)
  vi.stubEnv('COHORT_DATA_DIR', undefined)
  vi.stubEnv('COHORT_PROJECT_DIR', undefined)
  vi.stubEnv('COHORT_SKIP_QUIT_CONFIRMATION', undefined)
  vi.stubEnv('COHORT_TEST_HEADLESS', undefined)
  vi.stubEnv('ELECTRON_RENDERER_URL', undefined)
  mocks.window.isDestroyed.mockReturnValue(false)
  mocks.window.isMinimized.mockReturnValue(false)
  mocks.window.webContents.isDestroyed.mockReturnValue(false)
  mocks.window.webContents.isCrashed.mockReturnValue(false)
  mocks.window.webContents.mainFrame.url = new URL(
    '../../src/renderer/index.html',
    import.meta.url,
  ).href
  mocks.controller.hasActiveWork.mockReturnValue(false)
  mocks.controller.initialize.mockResolvedValue(snapshotFixture())
  mocks.controller.snapshot.mockReturnValue(snapshotFixture())
  mocks.controller.checkModelConnections.mockResolvedValue(snapshotFixture())
  mocks.controller.shutdown.mockResolvedValue()
  mocks.terminals.runningCount.mockReturnValue(0)
  mocks.terminals.shutdown.mockResolvedValue()
  mocks.terminals.closeOwner.mockResolvedValue()
  mocks.createTray.mockReturnValue(mocks.tray)
  mocks.dialog.showMessageBox.mockResolvedValue({ response: 0 })
  mocks.dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
})

afterEach(() => vi.unstubAllEnvs())

describe('desktop application lifecycle', () => {
  it('creates a cohort profile under appData for a packaged launch without an override', async () => {
    const appData = await mkdtemp(join(tmpdir(), 'cohort-app-data-'))
    const profile = join(appData, 'Cohort')
    try {
      mocks.app.isPackaged = true
      mocks.app.getPath.mockReturnValueOnce(appData).mockReturnValueOnce(profile)
      await import('../../src/main/index')
      await vi.waitFor(() => expect(mocks.window.loadFile).toHaveBeenCalledOnce())
      expect((await stat(profile)).isDirectory()).toBe(true)
      expect(mocks.app.setPath).toHaveBeenLastCalledWith('userData', profile)
      if (process.platform === 'win32')
        expect(mocks.app.setAppUserModelId).toHaveBeenCalledWith('dev.cohort.workspace')
    } finally {
      await rm(appData, { recursive: true, force: true })
    }
  })

  it.each([
    { platform: 'darwin' as const, isPackaged: false, expectedName: 'Cohort Dev' },
    { platform: 'darwin' as const, isPackaged: true, expectedName: 'Cohort' },
    { platform: 'win32' as const, isPackaged: false, expectedName: 'cohort' },
    { platform: 'win32' as const, isPackaged: true, expectedName: 'cohort' },
  ])(
    'preserves the macOS Keychain identity and uses the product name elsewhere ($platform, isPackaged=$isPackaged)',
    async ({ platform, isPackaged, expectedName }) => {
      const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      try {
        vi.stubEnv('COHORT_DATA_DIR', '/cohort-data')
        mocks.app.isPackaged = isPackaged
        await launch()
        expect(mocks.app.setName).toHaveBeenCalledExactlyOnceWith(expectedName)
        if (platform === 'darwin')
          expect(mocks.app.setAboutPanelOptions).toHaveBeenCalledWith({ applicationName: 'cohort' })
        expect(BrowserWindow).toHaveBeenCalledWith(
          expect.objectContaining({ title: BRAND.displayName }),
        )
      } finally {
        platformSpy.mockRestore()
      }
    },
  )

  it('integrates native appearance and follows saved theme changes without changing snapshot delivery', async () => {
    const initial = snapshotFixture()
    initial.settings!.global.appearance = 'dark'
    mocks.controller.initialize.mockResolvedValue(initial)
    await launch()
    expect(mocks.nativeTheme.themeSource).toBe('dark')
    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        title: BRAND.displayName,
        ...(process.platform === 'win32' || process.platform === 'darwin'
          ? { titleBarStyle: 'hidden' }
          : {}),
      }),
    )
    const next = snapshotFixture()
    next.settings!.global.appearance = 'light'
    mocks.controller.subscribe.mock.calls[0]![0](next)
    expect(mocks.nativeTheme.themeSource).toBe('light')
    expect(mocks.window.setBackgroundColor).toHaveBeenCalled()
    expect(mocks.window.webContents.send).toHaveBeenCalledWith(IPC.snapshot, next)
    const update = mocks.themeEvents.get('updated')
    expect(update).toBeDefined()
    mocks.nativeTheme.prefersReducedTransparency = true
    update!()
    expect(mocks.window.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    if (process.platform === 'darwin')
      expect(mocks.window.setVibrancy).toHaveBeenLastCalledWith(null)
    windowEvent('closed')
    expect(mocks.nativeTheme.removeListener).toHaveBeenCalledWith('updated', update)
  })

  it('permits local font access only in the trusted main document', async () => {
    await launch()
    const contents = mocks.window.webContents
    const check = contents.session.setPermissionCheckHandler.mock.calls[0]![0]
    const request = contents.session.setPermissionRequestHandler.mock.calls[0]![0]
    const trusted = { isMainFrame: true, requestingUrl: contents.mainFrame.url }

    for (const [caller, permission, details, allowed] of [
      [contents, 'local-fonts', trusted, true],
      [contents, 'local-fonts', { ...trusted, isMainFrame: false }, false],
      [contents, 'local-fonts', { ...trusted, requestingUrl: 'file:///other.html' }, false],
      [contents, 'local-fonts', { isMainFrame: true }, false],
      [{}, 'local-fonts', trusted, false],
      [contents, 'clipboard-read', trusted, false],
    ] as const) {
      expect(check(caller, permission, '', details)).toBe(allowed)
      const callback = vi.fn()
      request(caller, permission, callback, details)
      expect(callback).toHaveBeenCalledExactlyOnceWith(allowed)
    }
  })

  it('restores and updates solid native materials independently of the theme without overriding the OS', async () => {
    const initial = snapshotFixture()
    initial.settings!.global.reduceTransparency = true
    mocks.controller.initialize.mockResolvedValue(initial)
    await launch()
    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundColor: '#ffffff' }),
    )
    const next = snapshotFixture()
    const publish = mocks.controller.subscribe.mock.calls[0]![0]
    publish(next)
    expect(mocks.window.setBackgroundColor).toHaveBeenCalledOnce()
    const acrylicSupported =
      process.platform === 'win32' && Number(release().split('.')[2]) >= 22621
    if (acrylicSupported)
      expect(mocks.window.setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic')
    if (process.platform === 'darwin')
      expect(mocks.window.setVibrancy).toHaveBeenLastCalledWith('sidebar')
    next.settings!.global.reduceTransparency = true
    publish(next)
    expect(mocks.window.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    if (acrylicSupported)
      expect(mocks.window.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    if (process.platform === 'darwin')
      expect(mocks.window.setVibrancy).toHaveBeenLastCalledWith(null)
    mocks.nativeTheme.prefersReducedTransparency = true
    next.settings!.global.reduceTransparency = false
    publish(next)
    expect(mocks.window.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    if (acrylicSupported)
      expect(mocks.window.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    mocks.nativeTheme.prefersReducedTransparency = false
    mocks.nativeTheme.shouldUseHighContrastColors = true
    mocks.themeEvents.get('updated')!()
    expect(mocks.window.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
  })

  it('shows a native history error without adding recovery controls or starting project work', async () => {
    vi.stubEnv('COHORT_PROJECT_DIR', 'Q:\\fixture\\project')
    const storageError =
      'Unable to load workspace: Workspace history version mismatch: this build requires version 2.'
    mocks.controller.initialize.mockResolvedValue({ ...snapshotFixture(), storageError })
    await import('../../src/main/index')
    await vi.waitFor(() => expect(mocks.createTray).toHaveBeenCalledOnce())
    expect(mocks.dialog.showErrorBox).toHaveBeenCalledWith(
      'Workspace history could not be loaded',
      storageError,
    )
    expect(mocks.controller.openProject).not.toHaveBeenCalled()
    expect(mocks.controller.checkModelConnections).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
  })

  it('validates Provider writes and accepts them only from the trusted desktop window', async () => {
    await launch()
    const registration = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([name]) => name === IPC.saveProvider)
    if (!registration) throw new Error('Provider save was not registered at startup.')
    const invoke = async (...args: unknown[]): Promise<unknown> =>
      Reflect.apply(registration[1], undefined, args)
    const event = {
      sender: mocks.window.webContents,
      senderFrame: mocks.window.webContents.mainFrame,
    }
    await expect(invoke({ ...event, senderFrame: { url: event.senderFrame.url } })).rejects.toThrow(
      'cohort desktop window',
    )
    await expect(invoke(event, 'invalid')).rejects.toThrow('Invalid Provider connection')
    expect(mocks.controller.saveProvider).not.toHaveBeenCalled()
    const input = {
      name: 'Token account',
      provider: { type: 'copilot-token' },
      environment: [{ name: 'COPILOT_GITHUB_TOKEN', value: 'synthetic-only' }],
    }
    const saved = {
      snapshot: snapshotFixture(),
      profile: {
        id: 'new-connection',
        name: input.name,
        provider: input.provider,
        environmentNames: ['COPILOT_GITHUB_TOKEN'],
      },
    }
    mocks.controller.saveProvider.mockResolvedValue(saved)
    await expect(invoke(event, input)).resolves.toEqual(saved)
    expect(mocks.controller.saveProvider).toHaveBeenCalledWith(input)
  })

  it.each(['images', 'context'] as const)(
    'opens the native Instant %s picker without a project and preserves validation and cancellation',
    async (kind) => {
      const state = snapshotFixture()
      state.projects = []
      state.activeProjectId = null
      state.personal = personalProject(join(homedir(), 'cohort-data', 'personal', 'runtime'))
      const discussion = {
        id: 'instant-chat',
        projectId: PERSONAL_SPACE_ID,
        memberId: 'coordinator',
        title: 'New chat',
        titleSource: 'pending' as const,
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        contextFiles: [],
        status: 'idle' as const,
        error: null,
        messages: [],
      }
      state.discussions = [discussion]
      mocks.controller.snapshot.mockReturnValue(state)
      await launch()
      const registration = vi
        .mocked(ipcMain.handle)
        .mock.calls.find(([name]) => name === IPC.chooseFiles)
      if (!registration) throw new Error('Attachment selection was not registered at startup.')
      const invoke = async (...args: unknown[]): Promise<unknown> =>
        Reflect.apply(registration[1], undefined, args)
      const event = {
        sender: mocks.window.webContents,
        senderFrame: mocks.window.webContents.mainFrame,
      }
      await expect(
        invoke({ ...event, senderFrame: { url: event.senderFrame.url } }, discussion.id, kind),
      ).rejects.toThrow('cohort desktop window')
      await expect(invoke(event, 'missing-chat', kind)).rejects.toThrow(
        'This discussion is no longer available.',
      )
      expect(mocks.dialog.showOpenDialog).not.toHaveBeenCalled()
      await expect(invoke(event, discussion.id, kind)).resolves.toEqual({
        paths: [],
        attachments: [],
      })
      expect(mocks.controller.importSelectedFiles).not.toHaveBeenCalled()
      expect(mocks.dialog.showOpenDialog).toHaveBeenLastCalledWith(
        mocks.window,
        expect.objectContaining({
          title: kind === 'images' ? 'Add images' : 'Add Context files',
          defaultPath: homedir(),
          properties: ['openFile', 'multiSelections'],
          ...(kind === 'images'
            ? { filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }
            : {}),
        }),
      )
      const attachment = {
        id: 'a'.repeat(64),
        name: kind === 'images' ? 'chosen.png' : 'chosen.txt',
        kind: kind === 'images' ? ('image' as const) : ('file' as const),
        mediaType: kind === 'images' ? 'image/png' : 'text/plain',
        bytes: 42,
      }
      const selection = { paths: [], attachments: [attachment] }
      const path = join(homedir(), attachment.name)
      mocks.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] })
      mocks.controller.importSelectedFiles.mockResolvedValue(selection)
      mocks.controller.readAttachment.mockResolvedValue({
        attachment,
        content: 'data:image/png;base64,fixture',
      })
      await expect(invoke(event, discussion.id, kind)).resolves.toEqual(selection)
      expect(mocks.controller.importSelectedFiles).toHaveBeenCalledWith(discussion.id, [path], kind)
      expect(mocks.nativeImage.createFromDataURL).toHaveBeenCalledTimes(kind === 'images' ? 1 : 0)
      state.personal = undefined
      await expect(invoke(event, discussion.id, kind)).rejects.toThrow(
        'This project is no longer available.',
      )
      expect(mocks.dialog.showOpenDialog).toHaveBeenCalledTimes(2)
    },
  )

  it('loads the desktop without checking accounts and handles an explicit check without quitting', async () => {
    await launch()
    expect(mocks.controller.checkModelConnections).not.toHaveBeenCalled()
    expect(mocks.controller.subscribe.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.window.loadFile.mock.invocationCallOrder[0]!,
    )
    const registration = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([name]) => name === IPC.checkModelConnections)
    if (!registration) throw new Error('Model connection check was not registered at startup.')
    const invoke = async (): Promise<unknown> =>
      Reflect.apply(registration[1], undefined, [
        { sender: mocks.window.webContents, senderFrame: mocks.window.webContents.mainFrame },
      ])
    mocks.controller.checkModelConnections.mockRejectedValueOnce(
      new Error('The workspace cannot connect'),
    )
    await expect(invoke()).rejects.toThrow('The workspace cannot connect')
    await expect(invoke()).resolves.toEqual(snapshotFixture())
    expect(mocks.controller.checkModelConnections).toHaveBeenCalledTimes(2)
    expect(mocks.dialog.showErrorBox).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
  })

  it('checks for app updates only through the trusted no-argument IPC handler', async () => {
    await launch()
    const registration = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([name]) => name === IPC.checkForUpdates)
    if (!registration) throw new Error('App update check was not registered at startup.')
    const event = {
      sender: mocks.window.webContents,
      senderFrame: mocks.window.webContents.mainFrame,
    }
    const snapshot = snapshotFixture()
    mocks.controller.checkForUpdates.mockResolvedValue(snapshot)
    expect(() =>
      Reflect.apply(registration[1], undefined, [{ ...event, senderFrame: null }]),
    ).toThrow()
    expect(() => Reflect.apply(registration[1], undefined, [event, {}])).toThrow()
    expect(mocks.controller.checkForUpdates).not.toHaveBeenCalled()
    await expect(Reflect.apply(registration[1], undefined, [event])).resolves.toEqual(snapshot)
    expect(mocks.controller.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('hides on close and minimize without stopping work or snapshot delivery', async () => {
    await launch()
    mocks.controller.hasActiveWork.mockReturnValue(true)
    expect(windowEvent('close').preventDefault).toHaveBeenCalledOnce()
    windowEvent('minimize')
    appEvent('window-all-closed')
    const next = snapshotFixture()
    mocks.controller.subscribe.mock.calls[0]![0](next)
    expect(mocks.window.hide).toHaveBeenCalledTimes(2)
    expect(mocks.window.webContents.send).toHaveBeenCalledWith(expect.any(String), next)
    expect(mocks.controller.shutdown).not.toHaveBeenCalled()
    expect(mocks.controller.hasActiveWork).not.toHaveBeenCalled()
    expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
  })

  it('restores the same window from the tray, Dock activation and a second launch', async () => {
    const actions = await launch()
    mocks.window.isMinimized.mockReturnValue(true)
    actions.show()
    appEvent('activate')
    appEvent('second-instance')
    expect(mocks.window.restore).toHaveBeenCalledTimes(3)
    expect(mocks.window.show).toHaveBeenCalledTimes(3)
    expect(mocks.window.focus).toHaveBeenCalledTimes(3)
    expect(mocks.controller.initialize).toHaveBeenCalledOnce()
    expect(mocks.controller.checkModelConnections).not.toHaveBeenCalled()
  })

  it.each([
    { dataDirectory: '/cohort-data', headless: true },
    { dataDirectory: undefined, headless: false },
  ])(
    'only honors the headless override with a data directory ($dataDirectory)',
    async ({ dataDirectory, headless }) => {
      vi.stubEnv('COHORT_DATA_DIR', dataDirectory)
      vi.stubEnv('COHORT_TEST_HEADLESS', '1')
      const actions = await launch()
      mocks.window.once.mock.calls.find(([event]) => event === 'ready-to-show')?.[1]()
      actions.show()
      appEvent('activate')
      appEvent('second-instance')
      expect(mocks.window.show).toHaveBeenCalledTimes(headless ? 0 : 4)
      expect(mocks.window.focus).toHaveBeenCalledTimes(headless ? 0 : 3)
    },
  )

  it.each([
    { activeWork: true, terminals: 0, skipConfirmation: undefined },
    { activeWork: false, terminals: 1, skipConfirmation: '1' },
  ])(
    'restores the hidden window and confirms quitting with the default profile ($terminals running terminals)',
    async ({ activeWork, terminals, skipConfirmation }) => {
      vi.stubEnv('COHORT_SKIP_QUIT_CONFIRMATION', skipConfirmation)
      const actions = await launch()
      mocks.controller.hasActiveWork.mockReturnValue(activeWork)
      mocks.terminals.runningCount.mockReturnValue(terminals)
      actions.hide()
      actions.quit()
      await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())
      expect(mocks.window.show).toHaveBeenCalledOnce()
      expect(mocks.dialog.showMessageBox.mock.invocationCallOrder[0]!).toBeGreaterThan(
        mocks.window.show.mock.invocationCallOrder[0]!,
      )
      expect(mocks.terminals.shutdown).not.toHaveBeenCalled()
      expect(mocks.controller.shutdown).not.toHaveBeenCalled()
      expect(mocks.app.quit).not.toHaveBeenCalled()
      expect(mocks.tray.destroy).not.toHaveBeenCalled()
    },
  )

  it('quits without confirmation in an isolated automation profile and waits for shutdown', async () => {
    vi.stubEnv('COHORT_DATA_DIR', '/cohort-data')
    vi.stubEnv('COHORT_SKIP_QUIT_CONFIRMATION', '1')
    await launch()
    mocks.controller.hasActiveWork.mockReturnValue(true)
    mocks.terminals.runningCount.mockReturnValue(1)
    let finish!: () => void
    mocks.controller.shutdown.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    expect(appEvent('before-quit').preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(mocks.controller.shutdown).toHaveBeenCalledOnce())
    expect(mocks.terminals.shutdown).toHaveBeenCalledOnce()
    expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(mocks.window.show).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
  })

  it('coalesces quit requests, waits for shutdown and destroys the tray only on actual exit', async () => {
    const actions = await launch()
    let finish!: () => void
    mocks.controller.shutdown.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    actions.quit()
    actions.quit()
    expect(appEvent('before-quit').preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(mocks.controller.shutdown).toHaveBeenCalledOnce())
    expect(mocks.app.quit).not.toHaveBeenCalled()
    expect(mocks.tray.destroy).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
    expect(windowEvent('close').preventDefault).not.toHaveBeenCalled()
    expect(appEvent('before-quit').preventDefault).not.toHaveBeenCalled()
    appEvent('will-quit')
    expect(mocks.tray.destroy).toHaveBeenCalledOnce()
  })

  it('keeps the tray available and reports shutdown failure before permitting a retry', async () => {
    const actions = await launch()
    const failure = new Error('Copilot shutdown failed')
    mocks.controller.shutdown.mockRejectedValueOnce(failure)
    actions.quit()
    await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())
    expect(mocks.diagnostic).toHaveBeenCalledWith(
      expect.any(String),
      `${BRAND.displayName} shutdown failed.`,
      failure,
    )
    expect(mocks.window.show).toHaveBeenCalledOnce()
    expect(mocks.app.quit).not.toHaveBeenCalled()
    expect(mocks.tray.destroy).not.toHaveBeenCalled()
    await new Promise<void>((resolve) => setImmediate(resolve))
    actions.quit()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
    expect(mocks.controller.shutdown).toHaveBeenCalledTimes(2)
  })

  it('logs an initialization failure and quits without opening the desktop', async () => {
    const failure = new Error('The workspace could not initialize')
    mocks.controller.initialize.mockRejectedValueOnce(failure)
    await import('../../src/main/index')
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
    expect(mocks.diagnostic).toHaveBeenCalledWith(
      expect.any(String),
      `${BRAND.displayName} initialization failed.`,
      failure,
    )
    expect(mocks.dialog.showErrorBox).toHaveBeenCalledWith(
      `${BRAND.displayName} could not start`,
      failure.message,
    )
    expect(mocks.createTray).not.toHaveBeenCalled()
    expect(mocks.window.loadFile).not.toHaveBeenCalled()
  })

  it('does not initialize another workspace or runtime when another instance owns the data directory', async () => {
    mocks.app.requestSingleInstanceLock.mockReturnValue(false)
    await import('../../src/main/index')
    expect(mocks.app.quit).toHaveBeenCalledOnce()
    expect(mocks.controller.initialize).not.toHaveBeenCalled()
    expect(mocks.createTray).not.toHaveBeenCalled()
    expect(mocks.controller.checkModelConnections).not.toHaveBeenCalled()
  })

  it('confirms running user terminals independently of active Agent work and honors cancellation', async () => {
    const actions = await launch()
    mocks.terminals.runningCount.mockReturnValue(2)
    actions.quit()
    await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(
      mocks.window,
      expect.objectContaining({ detail: expect.stringContaining('2 running terminals') }),
    )
    expect(mocks.controller.hasActiveWork).toHaveBeenCalledOnce()
    expect(mocks.terminals.shutdown).not.toHaveBeenCalled()
    expect(mocks.controller.shutdown).not.toHaveBeenCalled()
  })

  it('waits for terminal cleanup before shutting down Agent runtimes or quitting', async () => {
    const actions = await launch()
    let stopped!: () => void
    mocks.terminals.shutdown.mockReturnValue(
      new Promise<void>((resolve) => {
        stopped = resolve
      }),
    )
    actions.quit()
    expect(mocks.terminals.shutdown).toHaveBeenCalledOnce()
    expect(mocks.controller.shutdown).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
    stopped()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
    expect(mocks.controller.shutdown).toHaveBeenCalledOnce()
  })

  it('cleans up renderer-owned terminals on reload or crash but not on tray hide', async () => {
    const actions = await launch()
    actions.hide()
    windowEvent('close')
    expect(mocks.terminals.closeOwner).not.toHaveBeenCalled()
    mocks.rendererEvents.get('did-start-navigation')!({ isMainFrame: true, isSameDocument: false })
    await vi.waitFor(() => expect(mocks.terminals.closeOwner).toHaveBeenCalledWith(1))
    mocks.rendererEvents.get('render-process-gone')!({}, { reason: 'crashed' })
    expect(mocks.terminals.closeOwner).toHaveBeenCalledTimes(2)
    expect(mocks.controller.shutdown).not.toHaveBeenCalled()
  })

  it('does not claim a clean quit when terminal cleanup fails', async () => {
    const actions = await launch()
    mocks.terminals.shutdown.mockRejectedValueOnce(new Error('Terminal did not stop'))
    actions.quit()
    await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())
    expect(mocks.controller.shutdown).not.toHaveBeenCalled()
    expect(mocks.app.quit).not.toHaveBeenCalled()
    await new Promise<void>((resolve) => setImmediate(resolve))
    actions.quit()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
  })

  it('retains the terminal owner after the native window accessor is destroyed', async () => {
    await launch()
    const contents = mocks.window.webContents
    Object.defineProperty(mocks.window, 'webContents', {
      configurable: true,
      get() {
        throw new Error('Object has been destroyed')
      },
    })
    try {
      mocks.rendererEvents.get('destroyed')!()
      expect(mocks.terminals.closeOwner).toHaveBeenCalledWith(1)
    } finally {
      Object.defineProperty(mocks.window, 'webContents', {
        configurable: true,
        writable: true,
        value: contents,
      })
    }
  })

  it('does not send terminal output to a crashed renderer', async () => {
    await launch()
    const { TerminalManager } = await import('../../src/main/terminal/terminal-manager')
    const options = vi.mocked(TerminalManager).mock.calls[0]![0]
    mocks.window.webContents.isCrashed.mockReturnValue(true)
    options.emit(1, { type: 'data', id: 'terminal', sequence: 1, data: 'test output' })
    expect(mocks.window.webContents.send).not.toHaveBeenCalled()
  })
})
