import { openRoster } from '../support/settings'
import { expect, test } from '@playwright/test'
import { release } from 'node:os'
import { openSettings, setAppearance, setReducedTransparency } from '../support/settings'
import { colorChannels, contrastRatio } from '../support/color-contrast'
import { isDesktopHeadless } from '../support/desktop'
import { openWorkspaceTool } from '../support/workbench'
import {
  application,
  page,
  launch,
  interactionState,
  fixtureWindow,
  newTopic,
  setupWorkspaceSuite,
  waitForMinimumViewport,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('appearance restores explicit modes across reload and native application restart', async () => {
  await openSettings(page)
  const original = await page
    .getByRole('combobox', { name: 'Appearance', exact: true })
    .inputValue()
  const originalTransparency = await page
    .getByRole('checkbox', { name: 'Reduce transparency', exact: true })
    .isChecked()
  try {
    await page.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption('dark')
    await expect(page.locator('.workspace')).toHaveCSS('background-color', 'rgb(10, 10, 10)')
    await setReducedTransparency(page, true)
    await application.close()
    await launch()
    await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true')
    await openSettings(page)
    await expect(
      page.getByRole('checkbox', { name: 'Reduce transparency', exact: true }),
    ).toBeChecked()
    await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toHaveValue(
      'dark',
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(233, 233, 233)')
    const nativeWindow = await application.browserWindow(page)
    await expect
      .poll(() => nativeWindow.evaluate((window) => window.isVisible()))
      .toBe(!isDesktopHeadless())
    await page.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption('light')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true')
    await openSettings(page)
    await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toHaveValue(
      'light',
    )
    await expect(page.locator('.workspace')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await application.close()
    await launch()
    await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true')
    await openSettings(page)
    await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toHaveValue(
      'light',
    )
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  } finally {
    if (!page.isClosed()) {
      await setReducedTransparency(page, originalTransparency)
      await openSettings(page)
      const selector = page.getByRole('combobox', { name: 'Appearance', exact: true })
      await selector.selectOption(original)
      await expect(selector).toHaveValue(original)
      await expect(selector).toBeEnabled()
      await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    }
  }
})

test('selecting an installed terminal font preserves the live shell and survives restart', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32' && process.platform !== 'darwin')
  const font = process.platform === 'win32' ? 'Courier New' : 'Menlo'
  const marker = 'cohort-terminal-font-sample'
  const original = (await page.evaluate(() => window.cohort.bootstrap())).settings!.global
  await setAppearance(page, 'dark')
  await openWorkspaceTool(page, 'Terminal')
  const host = page.locator('.terminal-host:visible')
  const input = host.locator('.xterm-helper-textarea')
  const rows = host.locator('.xterm-rows')
  const selector = page.getByRole('combobox', { name: 'Terminal font', exact: true })
  const back = page.getByRole('button', { name: 'Back to workspace', exact: true })
  try {
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    await expect(rows).not.toBeEmpty()
    const pid = await host.getAttribute('data-terminal-pid')
    await host.locator('.xterm').evaluate((element) => element.setAttribute('data-retained', 'yes'))
    await input.focus()
    await input.pressSequentially(
      process.platform === 'win32'
        ? "Write-Output ('cohort-' + 'terminal-font-sample')"
        : "printf '%s%s\\n' cohort- terminal-font-sample",
    )
    await page.keyboard.press('Enter')
    const sample = rows.getByText(marker, { exact: true })
    await expect(sample).toBeVisible()

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await openSettings(page)
    await expect(selector).toHaveValue('')
    const loadFonts = page.getByRole('button', { name: 'Load installed fonts' })
    await loadFonts.focus()
    await page.keyboard.press('Enter')
    await expect(
      selector.locator('option').filter({ hasText: new RegExp(`^${font}$`) }),
    ).toHaveCount(1)
    await page.keyboard.press('Shift+Tab')
    await expect(selector).toBeFocused()
    await selector.selectOption(font)
    await expect(selector).toHaveValue(font)
    await expect(selector).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath('terminal-font-settings-dark.png') })
    await back.click()

    await expect(input).toBeFocused()
    await expect(host).toHaveAttribute('data-terminal-pid', pid!)
    await expect(host.locator('.xterm')).toHaveAttribute('data-retained', 'yes')
    await expect(sample).toBeVisible()
    await expect(rows).toHaveCSS('font-family', new RegExp(`^"?${font}"?,`))
    const session = await page.context().newCDPSession(page)
    try {
      await session.send('DOM.enable')
      await session.send('CSS.enable')
      const { root } = await session.send('DOM.getDocument')
      await expect(async () => {
        await sample.evaluate((element) => element.setAttribute('data-font-sample', ''))
        const { nodeId } = await session.send('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: '[data-font-sample]',
        })
        const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
        expect(fonts).toContainEqual(
          expect.objectContaining({ familyName: font, glyphCount: marker.length }),
        )
      }).toPass({ timeout: 5_000 })
    } finally {
      await session.detach()
    }
    await host.screenshot({ path: testInfo.outputPath('terminal-font-live-dark.png') })

    const child = application.process()
    await application.close()
    expect(child.exitCode).toBe(0)
    await launch()
    await setAppearance(page, 'light')
    await openSettings(page)
    const nativeWindow = await application.browserWindow(page)
    const bounds = await nativeWindow.evaluate((window) => window.getBounds())
    try {
      const viewport = await nativeWindow.evaluate((window) => {
        window.setSize(900, 620)
        const [width, height] = window.getContentSize()
        return { width, height }
      })
      await waitForMinimumViewport(page, viewport)
      const restored = page.getByRole('combobox', { name: 'Terminal font', exact: true })
      const loadFonts = page.getByRole('button', { name: 'Load installed fonts' })
      await expect(restored).toHaveValue(font)
      await restored.scrollIntoViewIfNeeded()
      await expect(restored).toBeInViewport({ ratio: 1 })
      await expect(loadFonts).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath('terminal-font-settings-light.png') })
      const missing = 'Cohort Fixture Missing Mono'
      await page.evaluate(
        (terminalFontFamily) =>
          window.cohort.command({ type: 'save-terminal-font', terminalFontFamily }),
        missing,
      )
      await loadFonts.click()
      await expect(restored.locator('option:checked')).toHaveText(`${missing} (unavailable)`)
      await restored.selectOption('')
      await expect(restored).toHaveValue('')
    } finally {
      await nativeWindow.evaluate(
        (window, originalBounds) => window.setBounds(originalBounds),
        bounds,
      )
    }
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(
        (terminalFontFamily) =>
          window.cohort.command({ type: 'save-terminal-font', terminalFontFamily }),
        original.terminalFontFamily,
      )
      await setAppearance(page, original.appearance)
    }
  }
})

test('appearance follows system changes without losing drafts, reading or approval state', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.discussions[0]!.messages = [
    {
      id: 'appearance-reasoning',
      role: 'assistant',
      memberId: 'coordinator',
      kind: 'reasoning',
      content: 'Synthetic reasoning detail.',
      status: 'complete',
      createdAt: 0,
    },
    ...Array.from({ length: 30 }, (_, index) => ({
      id: `appearance-message-${index}`,
      role: 'assistant' as const,
      memberId: 'coordinator',
      content: `Synthetic message ${index}. ${'Keep this reading position. '.repeat(30)}`,
      status: 'complete' as const,
      createdAt: index + 1,
    })),
  ]
  state.approvals = [
    {
      id: 'appearance-question',
      projectId: state.projects[0]!.id,
      discussionId: state.discussions[0]!.id,
      runId: null,
      memberId: 'coordinator',
      kind: 'question',
      title: 'Appearance fixture question',
      detail: 'Respond only when explicitly authorized.',
      choices: [],
      allowFreeform: true,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await openSettings(fixture)
    const selector = fixture.getByRole('combobox', { name: 'Appearance', exact: true })
    await expect(selector.locator('option')).toHaveText(['System', 'Light', 'Dark'])
    await expect(selector).toHaveValue('system')
    await fixture.emulateMedia({ colorScheme: 'light' })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await fixture.emulateMedia({ colorScheme: 'dark' })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()

    const draft = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await draft.fill('Preserve this unsent draft.')
    const approval = fixture.locator('.approval-card')
    await expect(approval.locator('.approval-request')).toHaveAttribute('open')
    const answer = approval.getByRole('textbox', {
      name: 'Freeform answer Appearance fixture question',
      exact: true,
    })
    await answer.fill('Preserve this unsubmitted answer.')
    const reasoning = fixture.locator('.reasoning')
    await expect(reasoning).not.toHaveAttribute('open')
    await reasoning.locator('summary').click()
    await expect(reasoning).toHaveAttribute('open')
    const scroll = fixture.locator('.conversation-scroll')
    await scroll.evaluate((element) => {
      element.scrollTop = 80
    })
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
    await openSettings(fixture)
    await selector.selectOption('light')
    await fixture.emulateMedia({ colorScheme: 'light' })
    await fixture.emulateMedia({ colorScheme: 'dark' })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await selector.selectOption('dark')
    await fixture.emulateMedia({ colorScheme: 'light' })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(draft).toHaveValue('Preserve this unsent draft.')
    await expect(answer).toHaveValue('Preserve this unsubmitted answer.')
    await expect(approval.locator('.approval-request')).toHaveAttribute('open')
    await expect(reasoning).toHaveAttribute('open')
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
      { type: 'save-appearance', appearance: 'light' },
      { type: 'save-appearance', appearance: 'dark' },
    ])
    await openSettings(fixture)
    await selector.selectOption('system')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await fixture.emulateMedia({ colorScheme: 'dark' })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    await fixture.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
    await expect(selector).toBeVisible()
    await selector.selectOption('light')
    await expect(fixture.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), {
      ...state,
      settings: (await fixture.evaluate(() => window.cohort.bootstrap())).settings,
      activeProjectId: null,
      projects: [],
      discussions: [],
      executions: [],
      checks: [],
      approvals: [],
    })
    await expect(fixture.locator('.welcome')).toBeHidden()
    await expect(selector).toHaveValue('light')
    await selector.selectOption('system')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
  } finally {
    await fixture.close()
  }
})

test('appearance reports main-process save failures and keeps the persisted selection', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.emulateMedia({ colorScheme: 'dark' })
    await openSettings(fixture)
    const selector = fixture.getByRole('combobox', { name: 'Appearance', exact: true })
    await expect(selector).toHaveValue('system')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'setAppearanceError')('Global settings file is read-only'),
    )
    await selector.selectOption('light')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(selector).toHaveValue('system')
    await expect(fixture.locator('.error-banner')).toContainText(
      'Global settings file is read-only',
    )
    await fixture.reload()
    await openSettings(fixture)
    await expect(selector).toHaveValue('system')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
  } finally {
    await fixture.close()
  }
})

test('monochrome acrylic keeps workspace copy and readable contrast in both themes', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const copy = await fixture.locator('.app-shell').innerText()
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      expect(await fixture.locator('.app-shell').innerText()).toBe(copy)
      const surfaces = await fixture.evaluate(() => {
        const sidebar = getComputedStyle(document.querySelector('.sidebar')!)
        const composer = getComputedStyle(document.querySelector('.composer')!)
        const workspace = getComputedStyle(document.querySelector('.workspace')!)
        return {
          contrast: [
            { name: 'reading', text: workspace.color, background: workspace.backgroundColor },
            {
              name: 'navigation supporting text',
              text: getComputedStyle(document.querySelector('.sidebar-section .eyebrow')!).color,
              background: sidebar.backgroundColor,
            },
            { name: 'navigation', text: sidebar.color, background: sidebar.backgroundColor },
            {
              name: 'composer',
              text: getComputedStyle(document.querySelector('.composer .agent-settings-trigger')!)
                .color,
              background: composer.backgroundColor,
            },
            {
              name: 'placeholder',
              text: getComputedStyle(document.querySelector('.composer textarea')!, '::placeholder')
                .color,
              background: composer.backgroundColor,
            },
          ],
          navigation: sidebar.backgroundColor,
          composer: composer.backgroundColor,
          blur: sidebar.backdropFilter,
          reading: workspace.backgroundColor,
        }
      })
      for (const pair of surfaces.contrast) {
        const background = colorChannels(pair.background)
        const alpha = background[3] ?? 1
        const composite = background
          .slice(0, 3)
          .map((channel) => channel * alpha + (theme === 'dark' ? 255 : 0) * (1 - alpha))
        expect(
          contrastRatio(colorChannels(pair.text), composite),
          pair.name,
        ).toBeGreaterThanOrEqual(4.5)
      }
      expect(colorChannels(surfaces.navigation)[3] ?? 1).toBeLessThanOrEqual(0.75)
      expect(colorChannels(surfaces.composer)[3] ?? 1).toBeLessThan(1)
      expect(colorChannels(surfaces.reading)[3] ?? 1).toBe(1)
      expect(surfaces.blur).toBe('blur(24px)')
      await fixture.locator('.app-shell').evaluate((element) => {
        element.setAttribute('style', 'background-color: rgb(110, 155, 199)')
      })
      await test.info().attach(`monochrome-${theme}`, {
        body: await fixture.screenshot({ path: test.info().outputPath(`monochrome-${theme}.png`) }),
        contentType: 'image/png',
      })
    }
    await fixture.emulateMedia({ forcedColors: 'active' })
    await expect(fixture.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none')
    await expect(fixture.locator('.composer')).toHaveCSS('backdrop-filter', 'none')
    await expect(fixture.locator('.sidebar')).toHaveCSS(
      'background-color',
      await fixture
        .locator('.workspace')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
  } finally {
    await fixture.close()
  }
})

test('selected tabs use whole-item highlights without leading accents in both themes', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  const expectHighlight = async (selector: string) => {
    const selected = fixture.locator(selector)
    await expect(selected).toBeVisible()
    await expect(selected).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const decoration = await selected.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        shadow: style.boxShadow,
        horizontalOffsets: Array.from(
          style.boxShadow.matchAll(/(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/g),
          (match) => Number(match[1]),
        ),
        leftBorder: [style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor],
        rightBorder: [style.borderRightWidth, style.borderRightStyle, style.borderRightColor],
      }
    })
    if (decoration.shadow !== 'none')
      expect(decoration.horizontalOffsets.length, selector).toBeGreaterThan(0)
    for (const offset of decoration.horizontalOffsets) expect(offset, selector).toBe(0)
    expect(decoration.leftBorder, selector).toEqual(decoration.rightBorder)
  }
  try {
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expectHighlight('.discussion-row.active')
      await openRoster(fixture)
      await expectHighlight('.agent-tab.selected')
      await fixture.keyboard.press('Escape')
      await openWorkspaceTool(fixture, 'Files')
      await expectHighlight('.workbench-tab.active')
      await fixture.getByRole('button', { name: 'Close Files tab', exact: true }).click()
      await openSettings(fixture)
      await expectHighlight('.sidebar-footer .settings-entry[aria-pressed="true"]')
      await expectHighlight('.settings-scopes button[aria-selected="true"]')
      await expectHighlight('.settings-categories button[aria-selected="true"]:visible')
      const category = fixture.locator('.settings-categories button[aria-selected="true"]:visible')
      await category.focus()
      await fixture.keyboard.press('Tab')
      await fixture.keyboard.press('Shift+Tab')
      await expect(category).toBeFocused()
      await expect(category).toHaveCSS('outline-style', 'solid')
      await expect(category).toHaveCSS('outline-width', '2px')
      await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    }
  } finally {
    await fixture.close()
  }
})

test('sidebar restores opaque materials and system colors for accessibility preferences', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const session = await fixture.context().newCDPSession(fixture)
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      const sidebar = fixture.locator('.sidebar')
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      })
      await expect(sidebar).toHaveCSS(
        'background-color',
        theme === 'dark' ? 'rgb(18, 18, 18)' : 'rgb(245, 245, 245)',
      )
      await expect(sidebar).toHaveCSS('backdrop-filter', 'none')
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'active' }],
      })
      await expect(sidebar).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/)
      await expect(sidebar).toHaveCSS('backdrop-filter', 'none')
      expect(
        await sidebar.evaluate((element) =>
          getComputedStyle(element).getPropertyValue('--sidebar-muted').trim(),
        ),
      ).toBe('GrayText')
      await session.send('Emulation.setEmulatedMedia', { features: [] })
      await expect(sidebar).toHaveCSS('backdrop-filter', 'blur(24px)')
    }
  } finally {
    await fixture.close()
  }
})

test('native sidebar transmits at least a quarter of its background without fading content', async () => {
  const reduced = await application.evaluate(
    ({ nativeTheme }) =>
      nativeTheme.prefersReducedTransparency || nativeTheme.shouldUseHighContrastColors,
  )
  const supported =
    process.platform === 'darwin' ||
    (process.platform === 'win32' && Number(release().split('.')[2]) >= 22621)
  test.skip(reduced || !supported)
  const original = (await page.evaluate(() => window.cohort.bootstrap())).settings!.global
  const nativeWindow = await application.browserWindow(page)
  try {
    await setReducedTransparency(page, false)
    for (const theme of ['light', 'dark']) {
      await setAppearance(page, theme)
      const points = await page.evaluate(() => {
        const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect()
        const reading = document.querySelector('.workspace')!.getBoundingClientRect()
        return {
          sidebar: {
            x: Math.floor(sidebar.left + 6),
            y: Math.floor(sidebar.top + sidebar.height / 2),
            width: 1,
            height: 1,
          },
          reading: {
            x: Math.floor(reading.left + 6),
            y: Math.floor(reading.top + reading.height / 2),
            width: 1,
            height: 1,
          },
        }
      })
      const capture = () =>
        nativeWindow.evaluate(async (window, points) => {
          const sidebar = await window.webContents.capturePage(points.sidebar)
          const reading = await window.webContents.capturePage(points.reading)
          return {
            sidebarAlpha: sidebar.toBitmap({ scaleFactor: 1 })[3],
            readingAlpha: reading.toBitmap({ scaleFactor: 1 })[3],
          }
        }, points)
      const pixels = await capture()
      expect(
        pixels.sidebarAlpha,
        `${theme}: sidebar keeps a visible material tint`,
      ).toBeGreaterThanOrEqual(115)
      expect(
        pixels.sidebarAlpha,
        `${theme}: sidebar leaves strong background transmission`,
      ).toBeLessThanOrEqual(160)
      expect(pixels.readingAlpha, `${theme}: reading surface stays opaque`).toBe(255)
      await expect(page.locator('.sidebar')).toHaveCSS('opacity', '1')
      await setReducedTransparency(page, true)
      expect(
        (await capture()).sidebarAlpha,
        `${theme}: user preference makes native glass solid`,
      ).toBe(255)
      await expect(page.locator('.sidebar')).toHaveCSS('backdrop-filter', 'none')
      await setReducedTransparency(page, false)
      const restored = await capture()
      expect(restored.sidebarAlpha).toBeGreaterThanOrEqual(115)
      expect(restored.sidebarAlpha).toBeLessThanOrEqual(160)
    }
  } finally {
    await setReducedTransparency(page, original.reduceTransparency)
    await setAppearance(page, original.appearance)
  }
})

test('native controls integrate into existing workspace and Settings headers', async () => {
  test.skip(process.platform !== 'win32' && process.platform !== 'darwin')
  // Electron only reports Windows caption button insets for a shown window.
  const windowsOverlay = process.platform === 'win32' && !isDesktopHeadless()
  await expect(page.locator('html')).toHaveAttribute('data-platform', process.platform)
  const nativeWindow = await application.browserWindow(page)
  const originalBounds = await nativeWindow.evaluate((window) => window.getBounds())
  expect(
    await nativeWindow.evaluate((window) => window.getContentBounds().y - window.getBounds().y),
  ).toBeLessThanOrEqual(10)
  await expect(page.locator('.workspace-header')).toHaveCSS('-webkit-app-region', 'drag')
  await expect(page.locator('.header-actions')).toHaveCSS('-webkit-app-region', 'no-drag')
  const header = await page.locator('.workspace-header').boundingBox()
  expect(header?.y).toBe(0)
  if (windowsOverlay) {
    const padding = await page
      .locator('.workspace-header')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingRight))
    expect(padding).toBeGreaterThan(120)
  }
  await newTopic('Window chrome fixture')
  try {
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(900)
    const controls = await page.locator('.workspace-header').evaluate((element) => {
      const style = getComputedStyle(element)
      const safeRight = innerWidth - parseFloat(style.paddingRight) + 26
      return [...element.querySelectorAll('button')]
        .filter((button) => button.checkVisibility())
        .map((button) => {
          const box = button.getBoundingClientRect()
          return {
            name: button.getAttribute('aria-label') ?? button.textContent,
            visible: box.width > 0 && box.left >= element.getBoundingClientRect().left,
            safe: box.right <= safeRight,
          }
        })
    })
    expect(controls.length).toBeGreaterThan(0)
    for (const control of controls) {
      expect(control.visible, `${control.name} remains visible`).toBe(true)
      expect(control.safe, `${control.name} clears native window controls`).toBe(true)
    }
    await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
    await expect(page.getByRole('menu', { name: 'Workspace tools', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
    await openSettings(page)
    await expect(page.locator('.settings-header')).toHaveCSS('-webkit-app-region', 'drag')
    await expect(page.getByRole('button', { name: 'Back to workspace', exact: true })).toHaveCSS(
      '-webkit-app-region',
      'no-drag',
    )
    if (windowsOverlay) {
      const safe = await page.locator('.settings-header').evaluate((element) => {
        const style = getComputedStyle(element)
        const button = element.querySelector('button')!.getBoundingClientRect()
        return {
          padding: parseFloat(style.paddingRight),
          right: button.right,
          safeRight: innerWidth - parseFloat(style.paddingRight) + 26,
        }
      })
      expect(safe.padding).toBeGreaterThan(120)
      expect(safe.right).toBeLessThanOrEqual(safe.safeRight)
    }
  } finally {
    if (await page.locator('.settings-page').isVisible())
      await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await nativeWindow.evaluate((window, bounds) => window.setBounds(bounds), originalBounds)
  }
})

test('macOS traffic-light space stays clear with expanded and collapsed navigation', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.evaluate(() => {
      document.documentElement.dataset.platform = 'darwin'
    })
    const nativeWindow = await application.browserWindow(fixture)
    for (const [width, height] of [
      [1440, 1000],
      [900, 620],
    ] as const) {
      await nativeWindow.evaluate(
        (window, size) => window.setContentSize(size.width, size.height),
        { width, height },
      )
      await expect
        .poll(() => fixture.evaluate((width) => Math.abs(innerWidth - width), width))
        .toBeLessThanOrEqual(1)
      const brand = await fixture.locator('.brand').boundingBox()
      expect(brand!.y).toBe(0)
      expect(brand!.height).toBe(64)
      expect(
        (await fixture.locator('.brand').getByRole('img').boundingBox())!.x,
      ).toBeGreaterThanOrEqual(88)
      await fixture
        .getByRole('button', { name: 'Collapse project navigation', exact: true })
        .click()
      const symbolBounds = (await fixture.locator('.brand').getByRole('img').boundingBox())!
      expect(symbolBounds.x).toBeGreaterThanOrEqual(88)
      expect(Math.abs(symbolBounds.y + symbolBounds.height / 2 - 32)).toBeLessThanOrEqual(1)
      const expand = fixture.getByRole('button', { name: 'Expand project navigation', exact: true })
      const expandBounds = (await expand.boundingBox())!
      expect(expandBounds.y).toBeGreaterThanOrEqual(64)
      await openSettings(fixture)
      expect((await fixture.locator('.settings-header h1').boundingBox())!.x).toBeGreaterThan(72)
      await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
      await expand.click()
      await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
    }
  } finally {
    await fixture.close()
  }
})
