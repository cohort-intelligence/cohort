import { openRoster } from '../support/settings'
import { expect, test } from '@playwright/test'
import { openAgentSettings, openSettings, setAppearance } from '../support/settings'
import { openWorkspaceTool, resizeWorkbench, setWorkspaceWidth } from '../support/workbench'
import type { FileSelection } from '../../src/shared/attachments'
import { DISCUSSION_LIMITS } from '../../src/shared/conversation-values'
import {
  application,
  page,
  interactionState,
  fixtureWindow,
  chooseComposerAttachment,
  waitForMinimumViewport,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('UX composer grows before scrolling and shrinks when cleared', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const size = () =>
      message.evaluate((box) => ({ height: box.clientHeight, content: box.scrollHeight }))
    for (const theme of ['light', 'dark']) {
      await fixture.setViewportSize({ width: 1360, height: 800 })
      await setAppearance(fixture, theme)
      await expect(fixture.locator('html')).toHaveAttribute('data-theme', theme)
      const capture = (step: string) =>
        fixture.screenshot({ path: testInfo.outputPath(`${theme}-${step}.png`) })
      const initial = await size()
      await capture('1-empty')
      const shortDraft = 'Review the changes for the next release.\nCheck the desktop layout.'
      await message.fill(shortDraft)
      await capture('1-draft')
      await fixture.setViewportSize({ width: 980, height: 800 })
      const narrow = await size()
      await capture('1-narrow')
      await fixture.setViewportSize({ width: 1360, height: 620 })
      const short = await size()
      await fixture.setViewportSize({ width: 1360, height: 800 })
      await expect(message).toBeFocused()
      await expect(message).toHaveValue(shortDraft)
      expect(initial.height).toBeGreaterThan(narrow.height)
      expect(short.height).toBe(narrow.height)
      expect(await size()).toEqual(initial)
      const draft =
        'Review the changes for the next release.\n\nCheck the desktop layout.\nVerify keyboard navigation.\nSummarize any remaining issues.'
      await message.fill(draft)
      const grown = await size()
      expect(grown.height).toBeGreaterThan(initial.height)
      expect(grown.content).toBe(grown.height)
      await capture('2-grown')
      await message.fill(
        draft +
          '\n' +
          'Include the expected behavior and steps to reproduce each issue. '.repeat(30),
      )
      const capped = await size()
      expect(capped.content).toBeGreaterThan(capped.height)
      await capture('3-scroll')
      await message.clear()
      expect(await size()).toEqual(initial)
    }
  } finally {
    await fixture.close()
  }
})

test('UX adjustable panes keep conversation primary and offer full-width workspace tools', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state)
  try {
    await test.info().attach('conversation-default', {
      body: await fixture.screenshot({ path: test.info().outputPath('conversation-default.png') }),
      contentType: 'image/png',
    })
    await openAgentSettings(fixture, 'Coordinator')
    await fixture.screenshot({ path: test.info().outputPath('conversation-agent-settings.png') })
    await fixture.keyboard.press('Escape')
    await fixture.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep this draft')
    const navigation = fixture.getByRole('separator', { name: 'Resize project navigation' })
    const initial = Number(await navigation.getAttribute('aria-valuenow'))
    await navigation.press('ArrowRight')
    await expect(navigation).toHaveAttribute('aria-valuenow', String(initial + 16))
    const bounds = await navigation.boundingBox()
    expect(bounds).not.toBeNull()
    await fixture.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + 100)
    await fixture.mouse.down()
    await fixture.mouse.move(bounds!.x + bounds!.width / 2 + 35, bounds!.y + 100)
    await fixture.mouse.up()
    await expect(navigation).toHaveAttribute('aria-valuenow', String(initial + 51))
    await navigation.press('Home')
    await expect(navigation).toHaveAttribute('aria-valuenow', '180')
    await fixture.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
    await expect(fixture.locator('.navigation-pane')).toHaveCSS('width', '52px')
    await fixture.getByRole('button', { name: 'Expand project navigation', exact: true }).click()
    await expect(navigation).toHaveAttribute('aria-valuenow', '180')
    await openWorkspaceTool(fixture, 'Files')
    const evidence = fixture.getByRole('separator', { name: 'Resize workspace tools' })
    const evidenceWidth = Number(await evidence.getAttribute('aria-valuenow'))
    await evidence.press('ArrowLeft')
    await expect(evidence).toHaveAttribute('aria-valuenow', String(evidenceWidth + 16))
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect(fixture.locator('.work-area')).toBeHidden()
    await expect
      .poll(async () => {
        const panel = await fixture.locator('.workbench-pane').boundingBox()
        const body = await fixture.locator('.workspace-body').boundingBox()
        return panel!.width === body!.width
      })
      .toBe(true)
    await fixture.getByRole('button', { name: 'Restore split view', exact: true }).click()
    await expect(fixture.locator('.work-area')).toBeVisible()
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    await setWorkspaceWidth(fixture, 710)
    await expect(fixture.locator('.work-area')).toBeHidden()
    await expect(fixture.getByRole('button', { name: 'Expand workspace tool' })).toBeDisabled()
    const layout = await fixture.evaluate(() => {
      const controls = [
        document.querySelector('[aria-label="Close Files tab"]'),
        document.querySelector('[aria-label="Filter project files"]'),
        document.querySelector('.workbench-tabs'),
      ]
      const visible = controls.every((control) => {
        const bounds = control!.getBoundingClientRect()
        return (
          bounds.width > 0 &&
          bounds.height > 0 &&
          bounds.right <= innerWidth &&
          bounds.bottom <= innerHeight &&
          bounds.left >= 0 &&
          bounds.top >= 0
        )
      })
      const panel = document.querySelector('.workbench-pane')!.getBoundingClientRect()
      const body = document.querySelector('.workspace-body')!.getBoundingClientRect()
      return { visible, fullWidth: panel.width === body.width }
    })
    expect(layout).toEqual({ visible: true, fullWidth: true })
    await test.info().attach('evidence-narrow', {
      body: await fixture.screenshot({ path: test.info().outputPath('evidence-narrow.png') }),
      contentType: 'image/png',
    })
    const settings = await openSettings(fixture, 'repository')
    await expect(fixture.locator('.team-panel')).toBeVisible()
    await expect(fixture.getByRole('complementary', { name: 'Workspace tools' })).toBeHidden()
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await fixture.getByRole('button', { name: 'Close Files tab', exact: true }).click()
    await expect(fixture.getByRole('complementary', { name: 'Workspace tools' })).toHaveCount(0)
    await openWorkspaceTool(fixture, 'Files')
    await fixture
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: 'Current UX topic', exact: true })
      .click()
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
      'Keep this draft',
    )
    await expect(fixture.getByRole('button', { name: 'Send message', exact: true })).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('UX composer searches context and opens exact source files without changing busy or limit guards', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const project = state.projects[0]!
  project.files = Array.from({ length: 60 }, (_, index) => ({
    ...project.files[0]!,
    path: `src/context-${String(index).padStart(2, '0')}.ts`,
  }))
  state.discussions[0]!.contextFiles = project.files.slice(0, 2).map((file) => file.path)
  const fixture = await fixtureWindow(state)
  try {
    await chooseComposerAttachment(fixture, 'Context files')
    const search = fixture.getByRole('searchbox', { name: 'Search context files', exact: true })
    await search.fill('context-09')
    await expect(fixture.locator('.context-file-list').getByRole('checkbox')).toHaveCount(1)
    await fixture.getByRole('checkbox', { name: 'src/context-09.ts', exact: true }).check()
    await expect(fixture.locator('.context-results')).toContainText('3/')
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'commands')().filter(
          (command: { type: string }) => command.type !== 'refresh',
        ),
      ),
    ).toEqual([])
    await search.fill('not-a-file')
    await expect(fixture.locator('.context-file-list')).toContainText('No files match')
    await fixture.getByRole('button', { name: 'Apply selection', exact: true }).click()
    const chip = fixture
      .locator('.context-chip')
      .getByRole('button', { name: 'src/context-09.ts', exact: true })
    await chip.click()
    const panel = fixture.getByRole('complementary', { name: 'Workspace tools' })
    await resizeWorkbench(fixture, 360)
    await expect(panel.locator('.workbench-preview-path')).toHaveText('src/context-09.ts')
    await expect(panel.locator('.workbench-directory')).toHaveText(
      project.workspace?.path ?? project.path,
    )
    const code = panel.getByRole('region', {
      name: 'Source preview: src/context-09.ts',
      exact: true,
    })
    const codeBounds = await code.evaluate((element) => ({
      width: element.clientWidth,
      contentWidth: element.scrollWidth,
      documentWidth: document.documentElement.scrollWidth,
      viewport: innerWidth,
    }))
    expect(codeBounds.contentWidth).toBeGreaterThan(codeBounds.width)
    expect(codeBounds.documentWidth).toBe(codeBounds.viewport)
    await code.press('ArrowRight')
    await expect.poll(() => code.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    await panel.getByRole('button', { name: 'Back to files', exact: true }).click()
    await expect(
      panel.getByRole('textbox', { name: 'Filter project files', exact: true }),
    ).toBeVisible()
    await chip.click()
    await expect(panel.locator('.workbench-preview-path')).toHaveText('src/context-09.ts')
    await fixture
      .locator('.context-chip')
      .getByRole('button', { name: 'src/context-00.ts', exact: true })
      .click()
    await expect(panel.locator('.workbench-preview-path')).toHaveText('src/context-00.ts')
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'reads')())).toEqual([
      { kind: 'file', projectId: project.id, path: 'src/context-09.ts', runId: null },
      { kind: 'file', projectId: project.id, path: 'src/context-09.ts', runId: null },
      { kind: 'file', projectId: project.id, path: 'src/context-00.ts', runId: null },
    ])
    await fixture.getByRole('button', { name: 'Close Files tab', exact: true }).click()
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    current.discussions[0]!.contextFiles = project.files
      .slice(0, DISCUSSION_LIMITS.contextFiles)
      .map((file) => file.path)
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await chooseComposerAttachment(fixture, 'Context files')
    await search.fill('context-59')
    await expect(
      fixture.getByRole('checkbox', { name: 'src/context-59.ts', exact: true }),
    ).toBeDisabled()
    await expect(fixture.locator('.context-file-list')).toContainText('Context limit reached')
    current.discussions[0]!.status = 'running'
    current.agentRuns = [
      {
        projectId: project.id,
        discussionId: current.discussions[0]!.id,
        runId: null,
        memberId: 'coordinator',
        owner: 'user',
        phase: 'discussion',
      },
    ]
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await search.fill('context-00')
    await expect(
      fixture.getByRole('checkbox', { name: 'src/context-00.ts', exact: true }),
    ).toBeDisabled()
    await expect(fixture.locator('.context-file-list')).toContainText('Stop active discussion work')
    await openRoster(fixture)
    await expect(fixture.getByRole('tab', { name: 'Coordinator', exact: true })).toContainText(
      'Responding',
    )
    await fixture.getByRole('textbox', { name: 'Message', exact: true }).fill('Editable busy draft')
    await expect(fixture.getByRole('button', { name: 'Choose response to stop (1)' })).toBeVisible()
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute(
      'placeholder',
      /Add instructions/,
    )
    await expect(fixture.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
  } finally {
    await fixture.close()
  }
})

test('UX Context picker preserves batch choices across outside clicks, Escape and toggling', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  source.files = ['src/main.ts', 'src/other.ts', 'docs/design.md'].map((path) => ({
    ...source.files[0]!,
    path,
  }))
  const reference = {
    attachment: {
      id: 'c'.repeat(64),
      name: 'reference.md',
      kind: 'file' as const,
      mediaType: 'text/plain',
      bytes: 18,
    },
    content: 'External reference',
  }
  const fixture = await fixtureWindow(state, [], undefined, { attachments: [reference] })
  try {
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    const trigger = fixture.getByRole('button', { name: 'Add attachment', exact: true })
    const menu = fixture.getByRole('dialog', { name: 'Add attachments', exact: true })
    const picker = fixture.getByRole('dialog', { name: 'Choose Context files', exact: true })
    const search = picker.getByRole('searchbox', { name: 'Search context files', exact: true })
    await chooseComposerAttachment(fixture, 'Context files')
    await expect(search).toBeFocused()
    await search.fill('SRC/')
    await expect(picker.getByRole('checkbox')).toHaveCount(2)
    await picker.getByRole('checkbox', { name: 'src/main.ts', exact: true }).check()
    await picker.getByRole('checkbox', { name: 'src/other.ts', exact: true }).check()
    await expect(picker).toBeVisible()
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await message.click({ position: { x: (await message.boundingBox())!.width - 4, y: 4 } })
    await expect(picker).toBeHidden()
    await expect(message).toBeFocused()
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'commands')().filter(
          (command: { type: string }) => command.type !== 'refresh',
        ),
      ),
    ).toEqual([])
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'commands')().some(
          (command: { type: string }) => command.type === 'refresh',
        ),
      ),
    ).toBe(true)
    await chooseComposerAttachment(fixture, 'Context files')
    await expect(search).toHaveValue('SRC/')
    await expect(picker.getByRole('checkbox', { name: 'src/main.ts', exact: true })).toBeChecked()
    await picker.getByRole('button', { name: 'Back to attachments', exact: true }).click()
    const contextChoice = menu.getByRole('button', { name: 'Context files', exact: true })
    await expect(contextChoice).toBeFocused()
    await contextChoice.press('Enter')
    await expect(search).toHaveValue('SRC/')
    await fixture.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(menu).toBeVisible()
    await trigger.click()
    await expect(menu).toBeHidden()
    await chooseComposerAttachment(fixture, 'Context files')
    await expect(picker.getByRole('checkbox', { name: 'src/other.ts', exact: true })).toBeChecked()
    const selection: FileSelection = {
      paths: ['docs/design.md'],
      attachments: [reference.attachment],
    }
    await fixture.evaluate(
      (selection) => Reflect.get(window.cohort, 'setFileSelection')(selection),
      selection,
    )
    await picker.getByRole('button', { name: /Choose files from computer/ }).click()
    await expect(picker.locator('.context-results')).toContainText('4/20')
    const bounds = await picker.boundingBox()
    const viewport = await fixture.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
    await testInfo.attach('context-multiselect-minimum.png', {
      body: await fixture.screenshot({
        path: testInfo.outputPath('context-multiselect-minimum.png'),
      }),
      contentType: 'image/png',
    })
    await picker.getByRole('button', { name: 'Apply selection', exact: true }).click()
    await expect(picker).toBeHidden()
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'commands')().filter(
          (command: { type: string }) => command.type !== 'refresh',
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        type: 'set-context',
        paths: expect.arrayContaining(['src/main.ts', 'src/other.ts', 'docs/design.md']),
        attachmentIds: [reference.attachment.id],
        expectedContext: { paths: [], attachmentIds: [] },
      }),
    ])
    await expect(fixture.locator('.context-chip')).toHaveCount(3)
    await fixture.getByRole('button', { name: 'Preview reference.md', exact: true }).click()
    const preview = fixture.getByRole('dialog', { name: 'Preview reference.md', exact: true })
    await expect(preview).toContainText('External reference')
    await fixture.keyboard.press('Escape')
    await expect(preview).toBeHidden()
  } finally {
    await fixture.close()
  }
})
