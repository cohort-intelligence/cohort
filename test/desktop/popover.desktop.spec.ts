import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState } from '../support/feedback'
import {
  openAgentSettings,
  openSettings,
  setAppearance,
  setReducedTransparency,
} from '../support/settings'
import { colorChannels, contrastRatio } from '../support/color-contrast'
import { chooseComposerAttachment } from '../support/workspace-fixture'

function popoverState() {
  const state = feedbackState()
  state.agentRuns = []
  state.connection.models = [
    { id: 'popover-model', name: 'Popover model', supportsReasoningEffort: false },
  ]
  state.projects[0]!.files = ['src/first.ts', 'src/second.ts'].map((path) => ({ path, size: 10 }))
  return state
}

test('Skills popovers transmit backgrounds without fading text and all materials become solid on request', async ({
  openFeedback,
  application,
}) => {
  const state = popoverState()
  const original = state.settings!.global
  const page = await openFeedback(state)
  const native = await application.browserWindow(page)
  const media = await page.context().newCDPSession(page)
  const normalMedia = [
    { name: 'prefers-reduced-transparency', value: 'no-preference' },
    { name: 'prefers-contrast', value: 'no-preference' },
    { name: 'forced-colors', value: 'none' },
  ]
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Keep this draft while changing materials.')
  try {
    await media.send('Emulation.setEmulatedMedia', { features: normalMedia })
    for (const theme of ['light', 'dark']) {
      await setAppearance(page, theme)
      for (const reduced of [false, true]) {
        await setReducedTransparency(page, reduced)
        const popup = await openAgentSettings(page, 'Coordinator', 'Skills')
        await expect(popup).toBeVisible()
        const material = await popup.evaluate((element) => {
          const style = getComputedStyle(element)
          return {
            background: style.backgroundColor,
            blur: style.backdropFilter,
            opacity: style.opacity,
            text: [
              style.color,
              ...Array.from(
                element.querySelectorAll('.muted'),
                (item) => getComputedStyle(item).color,
              ),
            ],
            muted: style.getPropertyValue('--muted').trim(),
            primary: style.getPropertyValue('--text').trim(),
          }
        })
        expect(colorChannels(material.background)[3] ?? 1).toBeCloseTo(reduced ? 1 : 0.85, 3)
        expect(material.blur).toBe(reduced ? 'none' : 'blur(24px)')
        expect(material.opacity).toBe('1')
        expect(material.muted).toBe(material.primary)
        await page.evaluate(() => {
          const backdrop = document.createElement('div')
          backdrop.dataset.popupTestBackdrop = ''
          Object.assign(backdrop.style, {
            position: 'fixed',
            inset: '0',
            zIndex: '2147483647',
            pointerEvents: 'none',
          })
          document.body.append(backdrop)
        })
        const point = await popup.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          return {
            x: Math.floor(bounds.right - 10),
            y: Math.floor(bounds.top + bounds.height / 2),
            width: 1,
            height: 1,
          }
        })
        const pixels: number[][] = []
        for (const background of ['rgb(0, 0, 0)', 'rgb(255, 255, 255)']) {
          await page.locator('[data-popup-test-backdrop]').evaluate(async (element, background) => {
            if (!(element instanceof HTMLElement)) throw new Error('Test backdrop is missing.')
            element.style.background = background
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            )
          }, background)
          const pixel = await native.evaluate(async (window, point) => {
            const image = await window.webContents.capturePage(point)
            const bitmap = image.toBitmap({ scaleFactor: 1 })
            return [
              bitmap.readUInt8(2),
              bitmap.readUInt8(1),
              bitmap.readUInt8(0),
              bitmap.readUInt8(3),
            ]
          }, point)
          expect(pixel[3]).toBe(255)
          pixels.push(pixel.slice(0, 3))
          for (const text of material.text)
            expect(
              contrastRatio(colorChannels(text), pixel),
              `${theme}, reduced=${reduced}: text remains readable over ${background}`,
            ).toBeGreaterThanOrEqual(4.5)
        }
        for (const channel of [0, 1, 2]) {
          const transmission = pixels[1]![channel]! - pixels[0]![channel]!
          if (reduced) expect(Math.abs(transmission)).toBeLessThanOrEqual(1)
          else {
            expect(transmission / 255).toBeGreaterThanOrEqual(0.1)
            expect(transmission / 255).toBeLessThanOrEqual(0.2)
          }
        }
        await page.locator('[data-popup-test-backdrop]').evaluate((element) => {
          if (!(element instanceof HTMLElement)) throw new Error('Test backdrop is missing.')
          element.style.background =
            'repeating-linear-gradient(110deg, #161616 0 100px, #fafafa 100px 200px)'
        })
        await test.info().attach(`${theme}-${reduced ? 'solid' : 'acrylic'}-skills`, {
          body: await popup.screenshot({
            path: test.info().outputPath(`${theme}-${reduced ? 'solid' : 'acrylic'}-skills.png`),
          }),
          contentType: 'image/png',
        })
        await page.locator('[data-popup-test-backdrop]').evaluate((element) => element.remove())
        if (!reduced) {
          for (const feature of [
            { name: 'prefers-reduced-transparency', value: 'reduce' },
            { name: 'prefers-contrast', value: 'more' },
            { name: 'forced-colors', value: 'active' },
          ]) {
            await media.send('Emulation.setEmulatedMedia', {
              features: [...normalMedia.filter((item) => item.name !== feature.name), feature],
            })
            await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'false')
            await expect(popup).toHaveCSS('backdrop-filter', 'none')
            expect(
              colorChannels(
                await popup.evaluate((element) => getComputedStyle(element).backgroundColor),
              )[3] ?? 1,
            ).toBe(1)
          }
          await media.send('Emulation.setEmulatedMedia', { features: normalMedia })
        }
        await page.keyboard.press('Escape')
        await expect(popup).toBeHidden()
        await page.locator('.discussion-row.active').click({ button: 'right' })
        const menu = page.locator('.context-menu')
        await expect(menu).toHaveCSS('backdrop-filter', reduced ? 'none' : 'blur(24px)')
        expect(
          colorChannels(
            await menu.evaluate((element) => getComputedStyle(element).backgroundColor),
          )[3] ?? 1,
        ).toBeCloseTo(reduced ? 1 : 0.85, 3)
        if (!reduced) {
          await page.screenshot({
            path: test.info().outputPath(`${theme}-acrylic-context-menu.png`),
            clip: { x: 0, y: 48, width: 420, height: 360 },
            animations: 'disabled',
          })
        }
        await menu.getByRole('menuitem', { name: 'Archive discussion', exact: true }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        const modalMaterial = await page.locator('.modal').evaluate((element) => {
          const style = getComputedStyle(element)
          return { background: style.backgroundColor, blur: style.backdropFilter }
        })
        expect(colorChannels(modalMaterial.background)[3] ?? 1).toBeCloseTo(reduced ? 1 : 0.8, 3)
        expect(modalMaterial.blur).toBe(reduced ? 'none' : 'blur(24px)')
        if (!reduced) {
          await test.info().attach(`${theme}-acrylic-modal`, {
            body: await page.screenshot({
              path: test.info().outputPath(`${theme}-acrylic-modal.png`),
              animations: 'disabled',
            }),
            contentType: 'image/png',
          })
        }
        const surfaces = await page
          .locator('.modal, .modal-backdrop, .sidebar, .composer')
          .evaluateAll((elements) =>
            elements.map((element) => {
              const style = getComputedStyle(element)
              return { background: style.backgroundColor, blur: style.backdropFilter }
            }),
          )
        expect(surfaces).toHaveLength(4)
        if (reduced)
          for (const surface of surfaces) {
            expect(colorChannels(surface.background)[3] ?? 1).toBe(1)
            expect(surface.blur).toBe('none')
          }
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(message).toHaveValue('Keep this draft while changing materials.')
      }
    }
  } finally {
    await page
      .locator('[data-popup-test-backdrop]')
      .evaluateAll((elements) => elements.forEach((element) => element.remove()))
    await media.send('Emulation.setEmulatedMedia', { features: [] })
    await page.evaluate(
      async (original) => {
        await window.cohort.command({ type: 'save-appearance', appearance: original.appearance })
        await window.cohort.command({
          type: 'save-transparency',
          reduceTransparency: original.reduceTransparency,
        })
      },
      { appearance: original.appearance, reduceTransparency: original.reduceTransparency },
    )
    await media.detach()
    await native.dispose()
  }
})

test('transparency preview follows the slider without adding an interactive composer', async ({
  openFeedback,
  application,
}, testInfo) => {
  const page = await openFeedback(popoverState())
  const native = await application.browserWindow(page)
  await native.evaluate((window) => window.setSize(900, 680))
  const settings = await openSettings(page)
  const preview = settings.getByRole('figure', { name: 'Live preview' })
  const slider = settings.getByRole('slider', { name: 'Transparency', exact: true })
  const glass = preview.locator('.settings-transparency-glass')
  const background = () => glass.evaluate((element) => getComputedStyle(element).backgroundColor)
  await expect(preview.getByRole('textbox')).toHaveCount(0)
  for (const theme of ['light', 'dark']) {
    await settings.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption(theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await slider.fill('5')
    await expect(settings.locator('.settings-transparency-value')).toHaveText('5%')
    const before = await background()
    await preview.scrollIntoViewIfNeeded()
    await settings.screenshot({ path: testInfo.outputPath(`${theme}-05.png`) })
    await slider.fill('65')
    await expect.poll(background).not.toBe(before)
    await expect(settings.locator('.settings-transparency-value')).toHaveText('65%')
    await settings.screenshot({ path: testInfo.outputPath(`${theme}-65.png`) })
  }
  await settings.getByRole('checkbox', { name: 'Reduce transparency' }).check()
  await expect(slider).toBeDisabled()
  await expect(glass).toHaveCSS('backdrop-filter', 'none')
  await preview.scrollIntoViewIfNeeded()
  await settings.screenshot({ path: testInfo.outputPath('reduced.png') })
})

test('Reduce transparency is accessible, waits for saving and retains the saved choice after failures and reload', async ({
  openFeedback,
}) => {
  const page = await openFeedback(popoverState())
  const settings = await openSettings(page)
  const checkbox = settings.getByRole('checkbox', { name: 'Reduce transparency', exact: true })
  const theme = settings.getByRole('combobox', { name: 'Appearance', exact: true })
  await expect(checkbox).not.toBeChecked()
  await expect(checkbox).toHaveAccessibleDescription(
    'Use solid backgrounds and disable background blur throughout Cohort. System accessibility settings are always respected.',
  )
  const target = await checkbox.evaluate((element) => {
    const bounds = element.closest('label')!.getBoundingClientRect()
    return { width: bounds.width, height: bounds.height }
  })
  expect(target.width).toBeGreaterThanOrEqual(44)
  expect(target.height).toBeGreaterThanOrEqual(44)
  await theme.focus()
  await page.keyboard.press('Tab')
  await expect(checkbox).toBeFocused()
  const focus = await checkbox.evaluate((element) => {
    const style = getComputedStyle(element)
    return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) }
  })
  expect(focus.style).not.toBe('none')
  expect(focus.width).toBeGreaterThan(0)
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await checkbox.click()
  await expect(checkbox).toBeDisabled()
  await expect(theme).toBeDisabled()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'false')
  await page.evaluate(() => {
    Reflect.get(window.cohort, 'setSaveError')('Global settings file is read-only')
    Reflect.get(window.cohort, 'setSaveBlocked')(false)
  })
  await expect(checkbox).toBeEnabled()
  await expect(checkbox).not.toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'false')
  await expect(page.locator('.error-banner')).toContainText('Global settings file is read-only')
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')(null))
  await checkbox.click()
  await expect(checkbox).toBeChecked()
  await expect(checkbox).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true')
  await test.info().attach('reduce-transparency-setting', {
    body: await settings.screenshot({
      path: test.info().outputPath('reduce-transparency-setting.png'),
    }),
    contentType: 'image/png',
  })
  await page.reload()
  await openSettings(page)
  await expect(checkbox).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true')
  await setReducedTransparency(page, false)
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'false')
})

test('model popovers dismiss on outside clicks, Escape and their trigger while keeping automatic saves', async ({
  openFeedback,
}) => {
  const page = await openFeedback(popoverState())
  const trigger = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Keep the conversation draft.')
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await model.selectOption('popover-model')
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Discard changes', exact: true })).toHaveCount(
    0,
  )
  await expect(
    settings.getByRole('button', { name: 'Reload saved settings', exact: true }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await expect(settings).toBeHidden()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: false }),
  ])
  await trigger.click()
  await expect(model).toHaveValue('popover-model')
  await trigger.click()
  await expect(settings).toBeHidden()
  await trigger.click()
  await model.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
  await expect(settings).toBeVisible()
  await model.focus()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(model).toHaveValue('popover-model')
  await expect(settings.getByRole('button', { name: 'Save Agent', exact: true })).toHaveCount(0)
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]!.model).toBe('popover-model')
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await expect(settings).toBeHidden()
  await expect(message).toHaveValue('Keep the conversation draft.')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toHaveLength(1)
})

test('Context and Agent pickers share dismissal and open exclusively while retaining their own drafts', async ({
  openFeedback,
}) => {
  const page = await openFeedback(popoverState())
  const context = page.getByRole('button', { name: 'Add attachment', exact: true })
  const picker = page.getByRole('dialog', { name: 'Choose Context files', exact: true })
  const search = picker.getByRole('searchbox', { name: 'Search context files', exact: true })
  const selected = picker.getByRole('checkbox', { name: 'src/first.ts', exact: true })
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const tabs = settings.getByRole('tablist', { name: 'Agent settings', exact: true })
  const modelTab = tabs.getByRole('tab', { name: 'Model', exact: true })
  const skillsTab = tabs.getByRole('tab', { name: 'Skills', exact: true })
  const toolsTab = tabs.getByRole('tab', { name: 'Tools', exact: true })
  await expect(page.locator('.composer-options .agent-settings-trigger')).toHaveCount(1)
  await chooseComposerAttachment(page, 'Context files')
  await expect(search).toBeFocused()
  await expect(context).toHaveAttribute('aria-expanded', 'true')
  await search.fill('first')
  await search.press('ArrowDown')
  await expect(selected).toBeFocused()
  await selected.check()
  await runtime.click()
  await expect(picker).toBeHidden()
  await expect(settings).toBeVisible()
  await expect(modelTab).toBeFocused()
  await expect(modelTab).toHaveAttribute('aria-selected', 'true')
  await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('popover-model')
  await expect(runtime).toHaveText('popover-model')
  await modelTab.press('ArrowRight')
  await expect(skillsTab).toBeFocused()
  await expect(settings.getByRole('tabpanel', { name: 'Skills', exact: true })).toBeVisible()
  await skillsTab.press('End')
  await expect(toolsTab).toBeFocused()
  await expect(settings.getByRole('tabpanel', { name: 'Tools', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(
    settings.getByRole('checkbox', { name: 'Use Team built-in defaults', exact: true }),
  ).toHaveCount(0)
  await expect(
    settings.getByRole('checkbox', { name: 'Use filesystem tools', exact: true }),
  ).toBeVisible()
  await chooseComposerAttachment(page, 'Context files')
  await expect(settings).toBeHidden()
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('first')
  await expect(selected).toBeChecked()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.click({ position: { x: (await message.boundingBox())!.width - 4, y: 4 } })
  await expect(picker).toBeHidden()
  await chooseComposerAttachment(page, 'Context files')
  await expect(selected).toBeChecked()
  await search.press('Escape')
  await expect(picker).toBeHidden()
  await expect(context).toBeFocused()
  await chooseComposerAttachment(page, 'Context files')
  await expect(search).toHaveValue('first')
  await context.click()
  await expect(picker).toBeHidden()
  await runtime.click()
  await expect(modelTab).toHaveAttribute('aria-selected', 'true')
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'popover-model',
  )
  expect(
    await page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().filter(
        (command: { type: string }) => command.type !== 'refresh',
      ),
    ),
  ).toEqual([expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: false })])
  expect(
    await page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().some(
        (command: { type: string }) => command.type === 'refresh',
      ),
    ),
  ).toBe(true)
})

test('chat Agent settings stay anchored when returning from Plugin dialogs and Global settings', async ({
  openFeedback,
  application,
}, testInfo) => {
  const page = await openFeedback(popoverState())
  const trigger = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const options = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const settings = page.getByRole('region', { name: 'Settings', exact: true })
  const expectAnchored = async () => {
    await expect(options).toBeVisible()
    await expect
      .poll(() =>
        options.evaluate((panel) => {
          const anchor = [
            ...document.querySelectorAll<HTMLButtonElement>('button[popovertarget]'),
          ].find((button) => button.popoverTargetElement === panel)
          if (!anchor) throw new Error('Agent settings trigger is missing.')
          const a = anchor.getBoundingClientRect()
          const p = panel.getBoundingClientRect()
          return {
            blockGap: Math.round(Math.min(Math.abs(a.top - p.bottom), Math.abs(p.top - a.bottom))),
            inlineGap: Math.round(Math.min(Math.abs(a.left - p.left), Math.abs(a.right - p.right))),
            withinViewport:
              p.left >= 0 && p.top >= 0 && p.right <= innerWidth && p.bottom <= innerHeight,
          }
        }),
      )
      .toEqual({ blockGap: 0, inlineGap: 0, withinViewport: true })
  }
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Keep this unsent draft.')
  await message.evaluate((element) => element.setAttribute('data-return-draft', 'yes'))
  await openAgentSettings(page, 'Coordinator', 'Skills')
  await expectAnchored()
  await page.screenshot({ path: testInfo.outputPath('chat-skills-options.png') })
  await options.getByRole('button', { name: 'Add Skill', exact: true }).click()
  const add = page.getByRole('dialog', { name: 'Add Skill', exact: true })
  await add.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(add).toBeHidden()
  await expect(options).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('chat-after-add-cancel.png') })
  await expectAnchored()

  const native = await application.browserWindow(page)
  try {
    for (const [section, button, category, theme, width] of [
      ['Model', 'Manage providers', 'Providers', 'light', 900],
      ['Model', 'Manage providers', 'Providers', 'dark', 1280],
      ['Skills', 'Manage library', 'Skills & MCP', 'dark', 1280],
      ['Tools', 'Manage library', 'Skills & MCP', 'light', 900],
    ] as const) {
      await options.getByRole('tab', { name: section, exact: true }).click()
      const action = options.getByRole('button', { name: button, exact: true })
      await expect(action).toBeInViewport()
      await action.click()
      await expect(options).toBeHidden()
      await expect(settings.getByRole('tab', { name: 'Global', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(settings.getByRole('tab', { name: category, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      if (section !== 'Model') {
        const tab = section === 'Skills' ? /^Skills$/ : /^MCP Servers$/
        await expect(settings.getByRole('tab', { name: tab })).toHaveAttribute(
          'aria-selected',
          'true',
        )
      }
      await native.evaluate((window, size) => window.setContentSize(size, 680), width)
      await settings.getByRole('tab', { name: 'Appearance', exact: true }).click()
      await settings.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption(theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await settings.getByRole('tab', { name: category, exact: true }).click()
      await page.screenshot({
        path: testInfo.outputPath(`chat-${category.toLowerCase()}-${theme}.png`),
      })
      await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
      await expectAnchored()
      await expect(options.getByRole('tab', { name: section, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      if (section === 'Model') await expect(action).toBeFocused()
      await expect(message).toHaveValue('Keep this unsent draft.')
      await expect(message).toHaveAttribute('data-return-draft', 'yes')
      await page.screenshot({
        path: testInfo.outputPath(`chat-return-${section.toLowerCase()}-${theme}.png`),
      })
    }
    await page.keyboard.press('Escape')
    await expect(options).toBeHidden()
    await expect(trigger).toBeFocused()
  } finally {
    await native.dispose()
  }
})

test('Context popover stays anchored to its trigger as the window shrinks and grows', async ({
  openFeedback,
  application,
}) => {
  const state = popoverState()
  state.projects[0]!.team.members[0]!.model = 'context-model-with-a-long-name'
  state.projects[0]!.files = Array.from({ length: 50 }, (_, index) => ({
    path: `src/context-${index}.ts`,
    size: 10,
  }))
  const page = await openFeedback(state)
  const picker = page.getByRole('dialog', { name: 'Choose Context files', exact: true })
  const search = picker.getByRole('searchbox', { name: 'Search context files', exact: true })
  await chooseComposerAttachment(page, 'Context files')
  await search.fill('context-')
  await picker.getByRole('checkbox', { name: 'src/context-0.ts', exact: true }).check()
  const native = await application.browserWindow(page)
  try {
    for (const [width, height] of [
      [1440, 1000],
      [900, 620],
      [1200, 800],
    ] as const) {
      await native.evaluate((window, size) => window.setContentSize(size.width, size.height), {
        width,
        height,
      })
      // Native display scaling can round content bounds by one CSS pixel.
      await expect
        .poll(() => page.evaluate((expected) => Math.abs(innerWidth - expected), width))
        .toBeLessThanOrEqual(1)
      await expect
        .poll(() =>
          picker.evaluate((element) => {
            const trigger = document.querySelector('.composer-attachment-trigger')
            if (!trigger) throw new Error('Context trigger is missing.')
            const anchor = trigger.getBoundingClientRect()
            const panel = element.getBoundingClientRect()
            return {
              aboveTrigger: Math.abs(panel.bottom - anchor.top) <= 1,
              alignedWithTrigger:
                Math.abs(panel.left - anchor.left) <= 1 ||
                Math.abs(panel.right - anchor.right) <= 1,
              withinViewport:
                panel.left >= 0 &&
                panel.top >= 0 &&
                panel.right <= innerWidth &&
                panel.bottom <= innerHeight,
              horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
            }
          }),
        )
        .toEqual({
          aboveTrigger: true,
          alignedWithTrigger: true,
          withinViewport: true,
          horizontalOverflow: false,
        })
      await expect(search).toHaveValue('context-')
      await expect(
        picker.getByRole('checkbox', { name: 'src/context-0.ts', exact: true }),
      ).toBeChecked()
      await expect(
        picker.getByRole('button', { name: 'Apply selection', exact: true }),
      ).toBeInViewport()
      if (width === 900) {
        await test.info().attach('context-popover-minimum.png', {
          body: await page.screenshot({
            path: test.info().outputPath('context-popover-minimum.png'),
          }),
          contentType: 'image/png',
        })
      }
    }
  } finally {
    await native.dispose()
  }
})

test('sidebar discussion actions open from right-click and hover trigger without selecting inactive rows', async ({
  openFeedback,
}) => {
  const state = popoverState()
  const active = state.discussions[0]!
  state.discussions.push({
    ...active,
    id: 'secondary-topic',
    title: 'Secondary topic',
  })
  const longTitle =
    '为 langchain-azure 组建开发 Agent 团队并验证超长对话标题使用省略号截断而不出现横向滚动条'
  state.discussions.push({
    ...active,
    id: 'long-title-topic',
    title: longTitle,
  })
  const page = await openFeedback(state)
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus()
  const nav = page.getByRole('navigation', { name: 'Project discussions', exact: true })
  const overflow = await nav.evaluate((element) => {
    const label = element.querySelector('.discussion-item:last-child .truncate') as HTMLElement
    const style = getComputedStyle(label)
    return {
      horizontalScroll: element.scrollWidth > element.clientWidth,
      overflowX: getComputedStyle(element).overflowX,
      textOverflow: style.textOverflow,
      truncated: label.scrollWidth > label.clientWidth,
    }
  })
  expect(overflow).toEqual({
    horizontalScroll: false,
    overflowX: 'hidden',
    textOverflow: 'ellipsis',
    truncated: true,
  })
  const secondaryItem = nav
    .locator('.discussion-item')
    .filter({ has: page.getByRole('button', { name: 'Secondary topic', exact: true }) })
  const secondaryRow = secondaryItem.getByRole('button', { name: 'Secondary topic', exact: true })
  const secondaryTrigger = secondaryItem.getByRole('button', {
    name: 'Discussion actions for Secondary topic',
    exact: true,
  })
  await expect(secondaryTrigger).toHaveCSS('opacity', '0')
  await secondaryItem.hover()
  await expect(secondaryTrigger).toHaveCSS('opacity', '1')
  await secondaryTrigger.click()
  const menu = page.locator('.context-menu')
  await expect(menu).toBeVisible()
  await expect(secondaryTrigger).toHaveAttribute('aria-expanded', 'true')
  await secondaryTrigger.click()
  await expect(menu).toBeHidden()
  await expect(secondaryTrigger).toHaveAttribute('aria-expanded', 'false')

  await secondaryTrigger.focus()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Rename discussion', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(
    menu.getByRole('menuitem', { name: 'Archive discussion', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(secondaryTrigger).toBeFocused()

  const rowBox = (await secondaryRow.boundingBox())!
  await secondaryRow.click({
    button: 'right',
    position: { x: Math.round(rowBox.width / 2), y: Math.round(rowBox.height / 2) },
  })
  await expect(menu).toBeVisible()
  await expect(page.locator('.discussion-row[aria-current="page"]')).toHaveText(active.title)
  await menu.getByRole('menuitem', { name: 'Rename discussion', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Topic title', exact: true })).toHaveValue(
    'Secondary topic',
  )
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('.discussion-row[aria-current="page"]')).toHaveText(active.title)
})
