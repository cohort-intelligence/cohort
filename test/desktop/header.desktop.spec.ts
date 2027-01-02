import { expect, type Locator } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState } from '../support/feedback'
import { executionFixture } from '../support/renderer'
import { openSettings, setAppearance } from '../support/settings'
import { openFolderPicker } from '../support/project-navigation'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  expectWorkspaceToolMenuAnchored,
  expectWorkspaceTabsContained,
  openWorkspaceTool,
} from '../support/workbench'
import { addWorkbenchTab, workbenchPreferencesSchema } from '../../src/shared/workbench'

async function bounds(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`Missing layout bounds: ${locator}`)
  return box
}

async function expectHeaderAxis(header: Locator, controls: Locator[]) {
  const box = await bounds(header)
  expect(box.y).toBe(0)
  expect(box.height).toBe(64)
  for (const control of controls) {
    const item = await bounds(control)
    expect(Math.abs(item.y + item.height / 2 - 32), `${control}`).toBeLessThanOrEqual(1)
  }
}

test('Settings header shows and copies the current scope path at wide and narrow widths', async ({
  openFeedback,
  application,
}, testInfo) => {
  const state = feedbackState()
  const repositoryPath = '/sample/repositories/project/team.yaml'
  state.projects[0]!.settingsPath = repositoryPath
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  const capture = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
  for (const [theme, width] of [
    ['light', 1440],
    ['dark', 900],
  ] as const) {
    await nativeWindow.evaluate((win, size) => win.setContentSize(size, 740), width)
    await page.setViewportSize({ width, height: 740 })
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const settings = await openSettings(page)
    for (const [label, path] of [
      ['Global', state.settings!.globalPath],
      ['Repository', repositoryPath],
    ] as const) {
      if (label === 'Repository') await settings.getByRole('tab', { name: /^Repository/ }).click()
      const tools = settings.locator('.settings-header .settings-storage')
      const file = tools.getByRole('button', { name: `Show ${label} settings path` })
      const reload = tools.getByRole('button', { name: `Reload ${label} settings` })
      await expect(file).toHaveAttribute('title', path)
      await expect(file).toHaveCSS('-webkit-app-region', 'no-drag')
      await expect(reload).toBeInViewport()
      await expect(file.locator('code')).toBeVisible({ visible: width === 1440 })
      await capture(`${theme}-${label}-header`)
      await file.press('Enter')
      const dialog = settings.getByRole('dialog', { name: `${label} settings path` })
      await expect(dialog.locator('code')).toHaveText(path)
      await dialog.getByRole('button', { name: 'Copy path' }).click()
      await expect(dialog.getByRole('status')).toHaveText('Path copied')
      expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toContainEqual({
        type: 'copy',
        text: path,
      })
      await capture(`${theme}-${label}-copy`)
      await page.keyboard.press('Escape')
      await expect(file).toBeFocused()
    }
  }
})

test('workspace and Settings share fixed 64px chrome without stacked scope rows', async ({
  application,
  openFeedback,
}, testInfo) => {
  const state = feedbackState()
  state.projects[0]!.workspace = executionFixture().workspace
  const discussion = state.discussions[0]!
  state.discussions.push(
    ...Array.from({ length: 40 }, (_, index) => ({
      ...discussion,
      id: `header-topic-${index}`,
      title: `Header topic ${index}`,
    })),
  )
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  const brand = page.locator('.brand')
  const header = page.locator('.workspace-header')
  const branch = header.getByRole('button', { name: 'Choose source workspace', exact: true })
  const tools = header.getByRole('button', { name: 'Workspace tools', exact: true })
  const discussions = page.getByRole('navigation', { name: 'Project discussions', exact: true })
  await page.screenshot({ path: testInfo.outputPath('header-initial.png') })
  await expect(header).toHaveCSS('height', '64px')

  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    for (const [width, height] of [
      [1440, 900],
      [900, 620],
    ] as const) {
      await nativeWindow.evaluate(
        (window, size) => window.setContentSize(size.width, size.height),
        { width, height },
      )
      await expect
        .poll(() => page.evaluate((width) => Math.abs(innerWidth - width), width))
        .toBeLessThanOrEqual(1)
      await expect(header.getByRole('button', { name: 'Refresh project' })).toHaveCount(0)
      await expect(header.getByRole('button', { name: 'Discussion actions' })).toHaveCount(0)
      await expect(
        header.getByRole('button', { name: /^(Agent|(Show|Hide) Agent configuration)$/ }),
      ).toHaveCount(0)
      await expect(brand.locator('button')).toHaveCount(0)
      await expect(header.locator('.header-title > .muted')).toHaveCount(0)
      await expect(branch).toBeVisible()
      await expect(branch).toBeInViewport()
      await expect(branch).toContainText('main')
      const footer = page.locator('.sidebar-footer')
      const collapse = footer.getByRole('button', {
        name: 'Collapse project navigation',
        exact: true,
      })
      await expect(collapse).toBeInViewport({ ratio: 1 })
      const collapseBox = await bounds(collapse)
      const settingsBox = await bounds(
        footer.getByRole('button', { name: 'Settings', exact: true }),
      )
      expect(collapseBox.x + collapseBox.width).toBeLessThanOrEqual(settingsBox.x + 1)
      expect(
        Math.abs(collapseBox.y + collapseBox.height / 2 - (settingsBox.y + settingsBox.height / 2)),
      ).toBeLessThanOrEqual(1)
      await expectHeaderAxis(header, [
        brand.getByRole('img'),
        header.locator('.header-folder'),
        branch,
        header.locator('.header-title > strong'),
        tools.locator('span'),
      ])
      await expect(header.locator('.header-folder')).toHaveText(state.projects[0]!.name)
      await expect(
        header.getByRole('button', { name: 'Tool permissions: Manual', exact: true }),
      ).toHaveCount(0)
      await expect(
        page
          .locator('.composer-toolbar')
          .getByRole('button', { name: 'Tool permissions: Manual', exact: true }),
      ).toBeVisible()
      const wordmark = await bounds(brand.getByRole('img'))
      expect(wordmark.width / wordmark.height).toBeCloseTo(132 / 42, 2)
      await branch.focus()
      await page.keyboard.press('Enter')
      await expect(
        page.getByRole('dialog', { name: 'Source workspace', exact: true }),
      ).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(branch).toBeFocused()
      const originalBrand = await bounds(brand)
      await discussions.evaluate((element) => {
        element.scrollTop = element.scrollHeight
      })
      await expect
        .poll(() => discussions.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(0)
      expect(await bounds(brand)).toEqual(originalBrand)

      const settings = await openSettings(page)
      const back = settings.getByRole('button', { name: 'Back to workspace', exact: true })
      await expectHeaderAxis(settings.locator('.settings-header'), [
        brand.getByRole('img'),
        back,
        settings.getByRole('heading', { name: 'Settings', exact: true }),
        settings.getByRole('tab', { name: 'Global', exact: true }),
        settings.getByRole('tab', { name: /^Repository/ }),
      ])
      const backBox = await bounds(back)
      const titleBox = await bounds(
        settings.getByRole('heading', { name: 'Settings', exact: true }),
      )
      expect(backBox.width).toBeGreaterThanOrEqual(32)
      expect(backBox.height).toBeGreaterThanOrEqual(32)
      expect(titleBox.x - backBox.x - backBox.width).toBe(8)
      await expect(back).toHaveAttribute('title', 'Back to workspace (Esc)')
      await expect(back).toHaveText('')
      await expect(settings.locator('.settings-scopes')).toHaveCSS('border-bottom-width', '0px')
      expect((await bounds(settings.locator('.settings-layout:visible'))).y).toBe(64)
      await page.screenshot({ path: testInfo.outputPath(`settings-header-${theme}-${width}.png`) })
      await back.click()

      await collapse.click()
      await expect(branch).toBeVisible()
      await expect(branch).toBeInViewport()
      const expand = footer.getByRole('button', { name: 'Expand project navigation', exact: true })
      await expect(expand).toBeInViewport({ ratio: 1 })
      await expect(expand.locator('svg')).toBeVisible()
      await expectHeaderAxis(header, [brand.getByRole('img')])
      const symbol = await bounds(brand.getByRole('img'))
      const expandBox = await bounds(expand)
      const collapsedSettingsBox = await bounds(
        footer.getByRole('button', { name: 'Settings', exact: true }),
      )
      expect(symbol.width).toBe(24)
      expect(symbol.height).toBe(24)
      expect(expandBox.y + expandBox.height).toBeLessThanOrEqual(collapsedSettingsBox.y + 1)
      expect((await bounds(header.locator('.header-title'))).x).toBeGreaterThanOrEqual(
        symbol.x + symbol.width + 12,
      )
      await expand.click()
    }
  }
})

test('keeps branch access for detached Git workspaces without adding it to plain-folder conversations', async ({
  openFeedback,
}, testInfo) => {
  const state = feedbackState()
  state.projects[0]!.workspace = { ...executionFixture().workspace!, branch: null }
  state.projects[0]!.branch = null
  const git = await openFeedback(state)
  await expect(git.locator('.workspace-header .header-folder')).toHaveText(state.projects[0]!.name)
  await expect(
    git
      .locator('.workspace-header')
      .getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toBeVisible()
  const plainState = feedbackState()
  const plain = await openFeedback(plainState)
  await expect(plain.locator('.workspace-header .header-folder')).toHaveText(
    plainState.projects[0]!.name,
  )
  await expect(
    plain
      .locator('.workspace-header')
      .getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toHaveCount(0)
  await plain.screenshot({
    path: testInfo.outputPath('header-non-git-folder.png'),
    clip: { x: 0, y: 0, width: 1200, height: 140 },
    animations: 'disabled',
  })
})

test('scope fallback follows workspace width without losing focus or conversation state', async ({
  application,
  openFeedback,
}, testInfo) => {
  const state = feedbackState()
  state.projects[0]!.name = 'atlas-design-with-a-very-long-repository-name-'.repeat(4)
  state.discussions[0]!.messages = Array.from({ length: 30 }, (_, index) => ({
    id: `header-reading-${index}`,
    role: 'assistant' as const,
    memberId: 'coordinator',
    content: `Reading ${index}. ${'Keep this context. '.repeat(40)}`,
    status: 'complete' as const,
    createdAt: index,
  }))
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  const draft = page.getByRole('textbox', { name: 'Message', exact: true })
  await draft.fill('Keep this header-layout draft')
  const scroll = page.locator('.conversation-scroll')
  await scroll.evaluate((element) => {
    element.scrollTop = 80
    element.setAttribute('data-header-identity', 'retained')
  })
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
  await expect(page.locator('.conversation-updates')).toContainText('Reading earlier messages')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  const settings = page.locator('.settings-page')
  await expect(settings).toBeVisible()
  const global = settings.getByRole('tab', { name: 'Global', exact: true })
  const repository = settings.getByRole('tab', { name: /^Repository/ })
  const scopes = settings.getByRole('tablist', { name: 'Settings scope', exact: true })
  await global.focus()
  await page.keyboard.press('ArrowRight')
  await expect(repository).toBeFocused()
  await expect(repository).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('separator', { name: 'Resize project navigation' }).press('End')
  await repository.focus()

  for (const width of [921, 920, 921]) {
    await nativeWindow.evaluate((window, width) => window.setContentSize(width, 620), width)
    await page.setViewportSize({ width, height: 620 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    expect((await bounds(page.locator('.workspace'))).width).toBe(width - 320)
    await expect(repository).toBeFocused()
    const scopeBox = await bounds(scopes)
    if (width === 920) {
      const categories = await bounds(settings.locator('.settings-categories:visible'))
      const firstCategory = await bounds(
        settings.locator('.settings-categories:visible').getByRole('tab').first(),
      )
      expect(scopeBox.y).toBeGreaterThanOrEqual(64 + 12)
      expect(scopeBox.x).toBeGreaterThanOrEqual(categories.x + 12)
      expect(scopeBox.x + scopeBox.width).toBeLessThanOrEqual(categories.x + categories.width - 12)
      expect(scopeBox.y + scopeBox.height + 8).toBeLessThanOrEqual(firstCategory.y)
      await expect(settings.locator('.settings-project-name')).toBeHidden()
      await page.screenshot({ path: testInfo.outputPath('settings-scopes-narrow.png') })
    } else {
      expect(Math.abs(scopeBox.y + scopeBox.height / 2 - 32)).toBeLessThanOrEqual(1)
      await expect(settings.locator('.settings-project-name')).toBeVisible()
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBe(0)
    await expect(repository).toBeInViewport()
  }

  await page.keyboard.press('Home')
  await expect(global).toBeFocused()
  await page.keyboard.press('End')
  await expect(repository).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(global).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(settings.getByRole('button', { name: 'Show Global settings path' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(settings.getByRole('button', { name: 'Reload Global settings' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(settings.getByRole('tab', { name: 'Appearance', exact: true })).toBeFocused()
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue('Keep this header-layout draft')
  await expect(scroll).toHaveAttribute('data-header-identity', 'retained')
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
})

test('macOS chrome reserves traffic lights horizontally at every navigation width', async ({
  application,
  openFeedback,
}, testInfo) => {
  const page = await openFeedback(feedbackState())
  await page.locator('html').evaluate((element) => {
    element.dataset.platform = 'darwin'
  })
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.setContentSize(1000, 620))
  const brand = page.locator('.brand')
  const header = page.locator('.workspace-header')
  const wordmarkMask = await brand
    .getByRole('img')
    .evaluate((element) => getComputedStyle(element).maskImage)
  await expectHeaderAxis(header, [brand.getByRole('img')])
  expect((await bounds(brand.getByRole('img'))).x).toBeGreaterThanOrEqual(88)
  const resize = page.getByRole('separator', { name: 'Resize project navigation' })
  await resize.press('Home')
  await expect(brand.getByRole('img')).not.toHaveCSS('mask-image', wordmarkMask)
  expect((await bounds(brand.getByRole('img'))).width).toBe(24)
  const compactMask = await brand
    .getByRole('img')
    .evaluate((element) => getComputedStyle(element).maskImage)
  await resize.press('End')
  expect((await bounds(brand.getByRole('img'))).width).toBe(110)
  await page.screenshot({ path: testInfo.outputPath('header-macos-expanded.png') })

  await page.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
  await expect(brand.getByRole('img')).toHaveCSS('mask-image', compactMask)
  const symbolBox = await bounds(brand.getByRole('img'))
  const expand = page.getByRole('button', { name: 'Expand project navigation', exact: true })
  const expandBox = await bounds(expand)
  expect(symbolBox.x).toBeGreaterThanOrEqual(88)
  expect(expandBox.y).toBeGreaterThanOrEqual(64)
  await expectHeaderAxis(header, [brand.getByRole('img')])
  expect((await bounds(header.locator('.header-title'))).x).toBeGreaterThanOrEqual(
    symbolBox.x + symbolBox.width + 12,
  )
  const settings = await openSettings(page)
  const back = settings.getByRole('button', { name: 'Back to workspace', exact: true })
  expect((await bounds(back)).x).toBeGreaterThanOrEqual(symbolBox.x + symbolBox.width + 12)
  await expectHeaderAxis(settings.locator('.settings-header'), [brand.getByRole('img'), back])
  await page.screenshot({ path: testInfo.outputPath('header-macos-collapsed-settings.png') })
  await page.keyboard.press('Escape')
  await expand.click()
  await expect(page.locator('.sidebar')).not.toHaveClass(/collapsed/)
})

test('Settings keeps errors below the shared header', async ({ openFeedback }) => {
  const state = feedbackState()
  state.projects[0]!.scanError = 'Synthetic project scan error'
  const page = await openFeedback(state)
  const settings = await openSettings(page)
  await expectHeaderAxis(settings.locator('.settings-header'), [
    page.locator('.brand').getByRole('img'),
    settings.getByRole('heading', { name: 'Settings', exact: true }),
  ])
  await expect(page.getByRole('alert')).toContainText('Synthetic project scan error')
  expect((await bounds(page.getByRole('alert'))).y).toBeGreaterThanOrEqual(64)
})

for (const scope of ['global', 'repository'] as const) {
  test(`Settings shows ${scope} configuration errors once across scope changes`, async ({
    openFeedback,
  }) => {
    const state = feedbackState()
    const message = `Synthetic ${scope} settings error`
    if (scope === 'global') state.settings!.globalError = message
    else state.projects[0]!.settingsError = message
    const page = await openFeedback(state)
    const settings = await openSettings(page, scope)
    const alerts = settings.getByRole('alert').filter({ hasText: message })
    await expect(alerts).toHaveCount(1)
    await expect(settings.locator('.settings-errors')).toBeHidden()
    await settings.getByRole('tab', { name: scope === 'global' ? /^Repository/ : 'Global' }).click()
    await expect(alerts).toHaveCount(1)
    await expect(settings.locator('.settings-errors')).toContainText(message)
    await expectHeaderAxis(settings.locator('.settings-header'), [
      settings.getByRole('heading', { name: 'Settings', exact: true }),
    ])
    await settings.getByRole('tab', { name: scope === 'global' ? 'Global' : /^Repository/ }).click()
    await expect(alerts).toHaveCount(1)
    await expect(settings.locator('.settings-errors')).toBeHidden()
  })
}

test('Settings retains a configuration error from the other scope', async ({ openFeedback }) => {
  const state = feedbackState()
  const globalError = 'Synthetic global configuration error'
  const repositoryError = 'Synthetic repository configuration error'
  state.settings!.globalError = globalError
  state.projects[0]!.settingsError = repositoryError
  const page = await openFeedback(state)
  const settings = await openSettings(page, 'repository')
  await expect(settings.getByRole('alert').filter({ hasText: globalError })).toHaveCount(1)
  await expect(settings.getByRole('alert').filter({ hasText: repositoryError })).toHaveCount(1)
  await expect(settings.locator('.settings-errors')).toContainText(globalError)
  await expectHeaderAxis(settings.locator('.settings-header'), [
    settings.getByRole('heading', { name: 'Settings', exact: true }),
  ])
})

test('header folder button opens Recent projects and Ctrl/Cmd+O opens a new folder directly', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const alpha = join(directory, 'project-alpha')
  const beta = join(directory, 'project-beta')
  await mkdir(alpha)
  await mkdir(beta)
  await writeFile(join(alpha, 'index.ts'), 'export const alpha = true\n')
  await writeFile(join(beta, 'index.ts'), 'export const beta = true\n')

  let nextFolder = alpha
  await application.evaluate(({ dialog }) => {
    Reflect.set(globalThis, 'origHeaderSwitchDialog', dialog.showOpenDialog)
  })
  const setNextDialog = async (folder: string) => {
    nextFolder = folder
    await application.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, nextFolder)
  }

  try {
    await setNextDialog(alpha)
    await openFolderPicker(page)
    const folderButton = page.getByRole('button', {
      name: 'Switch project (project-alpha)',
      exact: true,
    })
    await expect(folderButton).toBeVisible()
    await expect(page.getByRole('button', { name: 'Project', exact: true })).toHaveAttribute(
      'title',
      'Switch project or open folder',
    )

    // Start a discussion so we verify drafts survive switching via the header button.
    await page.getByRole('button', { name: /Start in local folder/ }).click()
    const draft = page.locator('.composer textarea')
    await expect(draft).toBeVisible()
    await draft.fill('Keep this alpha draft')

    await setAppearance(page, 'light')
    await folderButton.hover()
    await page.screenshot({
      path: testInfo.outputPath('switch-project-header-light.png'),
      animations: 'disabled',
    })
    await setAppearance(page, 'dark')
    await folderButton.hover()
    await page.screenshot({
      path: testInfo.outputPath('switch-project-header-dark.png'),
      animations: 'disabled',
    })

    await folderButton.click()
    const recents = page.getByRole('region', { name: 'Recent workspaces', exact: true })
    await expect(recents).toBeVisible()
    await expect(draft).toHaveValue('Keep this alpha draft')
    await page.screenshot({
      path: testInfo.outputPath('switch-project-recents-dark.png'),
      animations: 'disabled',
    })

    // Return to alpha and verify draft is retained.
    await recents.getByRole('button', { name: 'Open project-alpha', exact: true }).click()
    await expect(recents).toBeHidden()
    await expect(draft).toHaveValue('Keep this alpha draft')

    // Press Ctrl/Cmd+O directly from an open project to open beta.
    await setNextDialog(beta)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+o' : 'Control+o')
    await expect(
      page.getByRole('button', { name: 'Switch project (project-beta)', exact: true }),
    ).toBeVisible()
  } finally {
    await application.evaluate(({ dialog }) => {
      const orig = Reflect.get(globalThis, 'origHeaderSwitchDialog')
      if (orig) dialog.showOpenDialog = orig
      Reflect.deleteProperty(globalThis, 'origHeaderSwitchDialog')
    })
  }
})

for (const scale of [1, 1.25, 1.5]) {
  test.describe(`native Windows chrome at ${scale}x DPI`, () => {
    test.use({ electronArgs: [`--force-device-scale-factor=${scale}`] })

    test('keeps the native overlay and Settings controls aligned and unobstructed', async ({
      application,
      directory,
    }, testInfo) => {
      test.skip(process.platform !== 'win32')
      const page = await application.firstWindow()
      await expect(page.locator('.workspace-header')).toHaveCSS('height', '64px')
      expect(await page.evaluate(() => devicePixelRatio)).toBeCloseTo(scale, 1)
      const source = join(directory, 'DPI project')
      await mkdir(source)
      await writeFile(join(source, 'preview.ts'), 'export const nativeHeader = true\n')
      await application.evaluate(({ dialog }, source) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
      }, source)
      await openFolderPicker(page)
      await openWorkspaceTool(page, 'Files')
      const directoryKey = await page.evaluate(async () => {
        const snapshot = await window.cohort.bootstrap()
        const context = await window.cohort.workbenchContext(snapshot.activeProjectId!)
        return context.scope.directoryKey
      })
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('cohort:workbench:v2')))
        .toContain('"files"')
      const preferences = workbenchPreferencesSchema.parse(
        JSON.parse((await page.evaluate(() => localStorage.getItem('cohort:workbench:v2')))!),
      )
      const saved = preferences.directories[directoryKey]!
      preferences.directories[directoryKey] = addWorkbenchTab(
        addWorkbenchTab(saved, 'terminal', 'native-header-terminal'),
        'terminal',
        'native-header-terminal-2',
      )
      await page.addInitScript((preferences) => {
        localStorage.setItem('cohort:workbench:v2', JSON.stringify(preferences))
      }, preferences)
      await page.reload()
      await expect(page.getByRole('tab', { name: 'Terminal 1', exact: true })).toBeVisible()
      const nativeWindow = await application.browserWindow(page)
      await nativeWindow.evaluate((window) => window.setContentSize(1100, 800))
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1100)
      const safeArea = await page.evaluate(() => {
        const probe = document.createElement('div')
        probe.style.cssText =
          'position:absolute;left:env(titlebar-area-x,0px);top:0;' +
          'width:env(titlebar-area-width,100vw);height:env(titlebar-area-height,0px);pointer-events:none'
        document.body.append(probe)
        const box = probe.getBoundingClientRect()
        probe.remove()
        return { height: box.height, left: box.left, right: box.right }
      })
      expect(safeArea.height).toBe(64)
      await expectHeaderAxis(page.locator('.workbench-header'), [
        page.getByRole('tab', { name: 'Terminal 1', exact: true }),
        page.getByRole('tab', { name: 'Terminal 2', exact: true }),
      ])
      await page.getByRole('tab', { name: 'Terminal 2', exact: true }).hover()
      await expect(
        page.getByRole('button', { name: 'Close Terminal 2 tab', exact: true }),
      ).toBeVisible()
      await expectWorkspaceTabsContained(page)
      for (const control of await page.locator('.workbench-header button:visible').all()) {
        const item = await bounds(control)
        expect(item.x + item.width).toBeLessThanOrEqual(safeArea.right)
        expect(item.x).toBeGreaterThanOrEqual(safeArea.left)
      }
      await page.screenshot({ path: testInfo.outputPath(`workbench-native-dpi-${scale}.png`) })
      const add = page.getByRole('button', { name: 'Add workspace tool', exact: true })
      await add.click()
      await expectWorkspaceToolMenuAnchored(page, add)
      await page.screenshot({ path: testInfo.outputPath(`tools-menu-native-dpi-${scale}.png`) })
      await page.keyboard.press('Escape')
      const settings = await openSettings(page)
      await expectHeaderAxis(settings.locator('.settings-header'), [
        page.locator('.brand').getByRole('img'),
        settings.getByRole('button', { name: 'Back to workspace', exact: true }),
        settings.getByRole('tab', { name: 'Global', exact: true }),
      ])
      const scopes = await bounds(settings.getByRole('tablist', { name: 'Settings scope' }))
      expect(scopes.x + scopes.width).toBeLessThanOrEqual(safeArea.right - 26)
      expect(scopes.x).toBeGreaterThanOrEqual(safeArea.left)
      await page.screenshot({ path: testInfo.outputPath(`header-native-dpi-${scale}.png`) })
      await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()
    })
  })
}
