import { expect, test } from '@playwright/test'
import { setAppearance } from '../support/settings'
import { selectRecentProject } from '../support/project-navigation'
import { feedbackApproval } from '../support/feedback'
import {
  WORKBENCH_LIMITS,
  addWorkbenchTab,
  emptyWorkbenchView,
  workbenchPreferencesSchema,
} from '../../src/shared/workbench'
import { WORKBENCH_STORAGE_KEY } from '../../src/renderer/workbench/preferences'
import {
  application,
  page,
  fixtureWindow,
  interactionState,
  newTopic,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'
import {
  addWorkspaceTool,
  expectWorkspaceToolMenuAnchored,
  expectWorkspaceTabsContained,
  openWorkbenchFile,
  openWorkspaceTool,
  resizeWorkbench,
  setWorkspaceWidth,
} from '../support/workbench'

setupWorkspaceSuite()

test('Files reuses its tab, file, filter, folders and scroll from every entrypoint and across restore', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const contents = {
    'src/first.ts': Array.from(
      { length: 400 },
      (_, index) => `export const first${index} = ${index}\n`,
    ).join(''),
    'src/second.ts': 'export const second = "another source file"\n',
  }
  state.projects[0]!.files = Object.entries(contents).map(([path, content]) => ({
    path,
    size: content.length,
  }))
  const fixture = await fixtureWindow(state, [], undefined, { fileContents: contents })
  const saved = async () => {
    const text = await fixture.evaluate(() => localStorage.getItem('cohort:workbench:v2'))
    return text
      ? Object.values(workbenchPreferencesSchema.parse(JSON.parse(text)).directories)[0]
      : null
  }
  try {
    await addWorkspaceTool(fixture, 'Files')
    const files = fixture.getByRole('tab', { name: 'Files', exact: true })
    const filePanel = await files.getAttribute('aria-controls')
    await expect(files).toBeFocused()
    await resizeWorkbench(fixture, 500)
    await openWorkbenchFile(fixture, 'src/first.ts')
    const firstPreview = fixture.getByRole('region', {
      name: 'Source preview: src/first.ts',
      exact: true,
    })
    await expect(firstPreview.locator('code')).toHaveText(contents['src/first.ts'])
    await fixture.getByRole('textbox', { name: 'Filter project files' }).fill('first')
    await firstPreview.hover()
    await fixture.mouse.wheel(0, 160)
    await expect
      .poll(async () => {
        const tab = (await saved())?.tabs.find(
          (item) => item.kind === 'files' && item.ordinal === 1,
        )
        return tab?.kind === 'files' ? tab.scroll : null
      })
      .toBe(160)
    await addWorkspaceTool(fixture, 'Files')
    await expect(files).toBeFocused()
    await expect(files).toHaveAttribute('aria-controls', filePanel!)
    await expect(
      fixture.getByRole('tab', { name: /^Files(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(1)
    await addWorkspaceTool(fixture, 'Git Diffs')
    await fixture
      .getByRole('textbox', { name: 'Commit message', exact: true })
      .fill('Keep Git draft')
    await fixture.getByRole('button', { name: 'Add workspace tool', exact: true }).click()
    await fixture.getByRole('menuitem', { name: /^Files/ }).click()
    await expect(files).toBeFocused()
    await expect(fixture.getByRole('textbox', { name: 'Filter project files' })).toHaveValue(
      'first',
    )
    await expect(firstPreview.locator('code')).toHaveText(contents['src/first.ts'])
    await expect.poll(() => firstPreview.evaluate((element) => element.scrollTop)).toBe(160)
    await expect(
      fixture.getByRole('tab', { name: /^Files(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(1)
    await expect
      .poll(async () => {
        const view = await saved()
        return view?.tabs.find((tab) => tab.id === view.active)?.ordinal
      })
      .toBe(1)
    await fixture.reload()
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(fixture.getByRole('textbox', { name: 'Filter project files' })).toHaveValue(
      'first',
    )
    await expect.poll(() => firstPreview.evaluate((element) => element.scrollTop)).toBe(160)
    await openWorkspaceTool(fixture, 'Git Diffs')
    await expect(fixture.getByRole('textbox', { name: 'Commit message', exact: true })).toHaveValue(
      'Keep Git draft',
    )
    await openWorkspaceTool(fixture, 'Files')
    const ids = await fixture
      .locator('.workbench-file-filter input')
      .evaluateAll((elements) => elements.map((element) => element.id))
    expect(new Set(ids).size).toBe(1)
    await expect(fixture.locator('.workbench-tab-ordinal')).toHaveCount(0)
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await fixture.screenshot({ path: testInfo.outputPath(`singleton-files-${theme}.png`) })
    }
  } finally {
    await fixture.close()
  }
})

test('the tool tab overflow menu lists only hidden tabs and retains keyboard selection and close', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const context = await fixture.evaluate(async () => {
      const state = await window.cohort.bootstrap()
      return window.cohort.workbenchContext(state.activeProjectId!)
    })
    let view = emptyWorkbenchView()
    view = addWorkbenchTab(view, 'files', 'overflow-files')
    for (let index = 1; index <= 8; index++)
      view = addWorkbenchTab(view, 'terminal', `overflow-terminal-${index}`)
    await fixture.addInitScript(
      ({ key, preferences }) => localStorage.setItem(key, JSON.stringify(preferences)),
      {
        key: WORKBENCH_STORAGE_KEY,
        preferences: { version: 2, directories: { [context.scope.directoryKey]: view } },
      },
    )
    await fixture.reload()
    const tabs = fixture.getByRole('tablist', { name: 'Workspace tool tabs', exact: true })
    await expectWorkspaceTabsContained(fixture)
    expect(await tabs.getByRole('tab').count()).toBeLessThan(9)
    const first = tabs.getByRole('tab', { name: 'Files', exact: true })
    const last = tabs.getByRole('tab', { name: 'Terminal 8', exact: true })
    await last.press('Home')
    await expect(first).toBeFocused()
    await expectWorkspaceTabsContained(fixture)
    await first.press('End')
    await expect(last).toBeFocused()
    await expectWorkspaceTabsContained(fixture)
    await expect(tabs.locator('[role="tab"][tabindex="0"]')).toHaveCount(1)
    const more = fixture.getByRole('button', { name: 'Show hidden workspace tabs', exact: true })
    const menu = fixture.getByRole('menu', { name: 'Hidden workspace tabs', exact: true })
    const items = menu.getByRole('menuitem')
    const expectHiddenTabs = async () => {
      const labels = (includeHidden: boolean) =>
        tabs
          .getByRole('tab', { includeHidden })
          .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')!))
      const visible = new Set(await labels(false))
      await expect(items).toHaveText((await labels(true)).filter((name) => !visible.has(name)))
    }

    await more.press('ArrowDown')
    await expectWorkspaceToolMenuAnchored(fixture, more, 'Hidden workspace tabs')
    await expectHiddenTabs()
    await expect(menu.getByRole('menuitem', { name: 'Files', exact: true })).toBeFocused()
    await fixture.keyboard.press('End')
    await expect(items.last()).toBeFocused()
    await fixture.keyboard.press('Home')
    await fixture.keyboard.press('Enter')
    await expect(first).toBeFocused()
    await expect(menu).toBeHidden()
    await more.click()
    await expectHiddenTabs()
    await menu.getByRole('menuitem', { name: 'Terminal 8', exact: true }).click()
    await expect(last).toBeFocused()
    await openWorkspaceTool(fixture, 'Files')
    await expect(first).toBeFocused()
    await expect(tabs.locator('[role="tab"]')).toHaveCount(9)
    await more.click()
    await menu.getByRole('menuitem', { name: 'Terminal 8', exact: true }).click()
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expectWorkspaceTabsContained(fixture)
      await fixture.screenshot({ path: testInfo.outputPath(`tabs-overflow-${theme}.png`) })
      await more.click()
      await fixture.screenshot({ path: testInfo.outputPath(`tabs-overflow-menu-${theme}.png`) })
      await fixture.keyboard.press('Escape')
      await expect(more).toBeFocused()
    }
    await last.press('Delete')
    await fixture.getByRole('button', { name: 'Stop and close', exact: true }).click()
    await expect(last).toHaveCount(0)
    await expect(tabs.getByRole('tab', { name: 'Terminal 7', exact: true })).toBeFocused()
    await fixture.getByRole('button', { name: 'Close Terminal 6 tab', exact: true }).click()
    await expect(tabs.getByRole('tab', { name: 'Terminal 6', exact: true })).toHaveCount(0)
    await expect(tabs.getByRole('tab', { name: 'Terminal 7', exact: true })).toBeFocused()
    expect(await fixture.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    )
  } finally {
    await fixture.close()
  }
})

test('two terminals only offer tab overflow when needed and retain narrow header actions', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.addStyleTag({ content: ':root { --window-controls-end: 140px !important; }' })
    await addWorkspaceTool(fixture, 'Terminal')
    await addWorkspaceTool(fixture, 'Terminal')
    await resizeWorkbench(fixture, 430)
    const header = fixture.locator('.workbench-header')
    const more = header.getByRole('button', { name: 'Show hidden workspace tabs', exact: true })
    const menu = fixture.getByRole('menu', { name: 'Hidden workspace tabs', exact: true })
    const tabs = header.getByRole('tablist', { name: 'Workspace tool tabs', exact: true })
    const first = tabs.getByRole('tab', { name: 'Terminal 1', exact: true })
    const second = tabs.getByRole('tab', { name: 'Terminal 2', exact: true })
    const add = header.getByRole('button', { name: 'Add workspace tool', exact: true })
    const expand = header.getByRole('button', { name: 'Expand workspace tool', exact: true })
    const hide = header.getByRole('button', { name: 'Hide workspace tools', exact: true })
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expect(header.locator('.workbench-tabs-more')).toHaveCount(0)
      await expect(first).toBeVisible()
      await expect(second).toBeVisible()
      await expect(add).toBeVisible()
      await expectWorkspaceTabsContained(fixture)
      await expect(header).toHaveCSS('height', '64px')
      await fixture.screenshot({ path: testInfo.outputPath(`tabs-fit-${theme}.png`) })
    }
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Retain this draft while fitting tabs.')
    await composer.focus()
    await header.evaluate((element) => element.style.setProperty('inline-size', '320px'))
    await expect(header).toHaveCSS('width', '320px')
    await expectWorkspaceTabsContained(fixture)
    await expect(first).toBeHidden()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue('Retain this draft while fitting tabs.')
    await more.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Terminal 1', exact: true })).toBeFocused()
    await header.evaluate((element) => element.style.removeProperty('inline-size'))
    await expect(more).toHaveCount(0)
    await expect(second).toBeFocused()

    await resizeWorkbench(fixture, 360)
    await expectWorkspaceTabsContained(fixture)
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await expect(hide).toBeVisible()
    await more.click()
    await expectWorkspaceToolMenuAnchored(fixture, more, 'Hidden workspace tabs')
    await expect(menu.getByRole('menuitem')).toHaveText(['Terminal 1'])
    await menu.getByRole('menuitem', { name: 'Terminal 1', exact: true }).click()
    await expect(first).toBeFocused()
    await expectWorkspaceTabsContained(fixture)

    await expand.click()
    await expect(fixture.locator('.workspace-body')).toHaveAttribute(
      'data-workbench-mode',
      'expanded',
    )
    const restore = header.getByRole('button', { name: 'Restore split view', exact: true })
    const expandedGeometry = await expect
      .poll(async () => {
        const headerBox = await header.boundingBox()
        const tabsBox = await tabs.boundingBox()
        const addBox = await add.boundingBox()
        const restoreBox = await restore.boundingBox()
        const hideBox = await hide.boundingBox()
        if (!headerBox || !tabsBox || !addBox || !restoreBox || !hideBox) return null
        return {
          addNextToTabs: Math.abs(addBox.x - (tabsBox.x + tabsBox.width)) <= 8,
          actionsRightAligned:
            Math.abs(hideBox.x + hideBox.width - (headerBox.x + headerBox.width - 148)) <= 2,
          actionsGrouped: Math.abs(hideBox.x - (restoreBox.x + restoreBox.width)) <= 4,
          separatedFromTabs: restoreBox.x - (addBox.x + addBox.width) > 40,
        }
      })
      .toEqual({
        addNextToTabs: true,
        actionsRightAligned: true,
        actionsGrouped: true,
        separatedFromTabs: true,
      })
    void expandedGeometry
    await setAppearance(fixture, 'dark')
    await fixture.screenshot({ path: testInfo.outputPath('header-actions-expanded-dark.png') })
    await setAppearance(fixture, 'light')
    await fixture.screenshot({ path: testInfo.outputPath('header-actions-expanded-light.png') })

    await restore.click()
    await expect(fixture.locator('.workspace-body')).toHaveAttribute('data-workbench-mode', 'split')
    await resizeWorkbench(fixture, 560)
    await setAppearance(fixture, 'dark')
    await fixture.screenshot({ path: testInfo.outputPath('header-actions-split-dark.png') })
    await hide.click()
    await expect(fixture.locator('.workbench-pane')).toBeHidden()
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
  } finally {
    await fixture.close()
  }
})

test('same-directory terminals remain independent and natural exit removes only its own tab', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await addWorkspaceTool(fixture, 'Files')
    await addWorkspaceTool(fixture, 'Terminal')
    const host = fixture.locator('.terminal-host:visible')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    const first = (await host.getAttribute('data-terminal-id'))!
    const firstPid = (await host.getAttribute('data-terminal-pid'))!
    await addWorkspaceTool(fixture, 'Terminal')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    const second = (await host.getAttribute('data-terminal-id'))!
    expect(second).not.toBe(first)
    const secondPid = (await host.getAttribute('data-terminal-pid'))!
    expect(secondPid).not.toBe(firstPid)
    await fixture.evaluate(
      ({ first, second }) => {
        Reflect.get(window.cohort, 'emitTerminalOutput')(first, 'FIRST_TERMINAL_ONLY\r\n')
        Reflect.get(window.cohort, 'emitTerminalOutput')(second, 'SECOND_TERMINAL_ONLY\r\n')
      },
      { first, second },
    )
    await expect(host).toContainText('SECOND_TERMINAL_ONLY')
    await expect(host).not.toContainText('FIRST_TERMINAL_ONLY')
    await fixture.getByRole('tab', { name: 'Terminal 1', exact: true }).click()
    await expect(host).toContainText('FIRST_TERMINAL_ONLY')
    await expect(host).not.toContainText('SECOND_TERMINAL_ONLY')
    await fixture.getByRole('tab', { name: 'Terminal 2', exact: true }).click()
    await host.locator('.xterm-helper-textarea').focus()
    await fixture.evaluate((id) => Reflect.get(window.cohort, 'exitTerminal')(id), first)
    await expect(fixture.getByRole('tab', { name: 'Terminal 2', exact: true })).toHaveCount(0)
    const remaining = fixture.getByRole('tab', { name: 'Terminal', exact: true })
    await expect(remaining).toHaveAttribute('aria-selected', 'true')
    await expect(host.locator('.xterm-helper-textarea')).toBeFocused()
    await expect(host).toHaveAttribute('data-terminal-id', second)
    await expect(host).toHaveAttribute('data-terminal-pid', secondPid)
    await expect(fixture.locator('.workbench-tab-ordinal')).toHaveCount(0)
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Do not steal this conversation focus')
    await fixture.evaluate((id) => Reflect.get(window.cohort, 'exitTerminal')(id), second)
    await expect(fixture.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(composer).toBeFocused()
    await expect(fixture.getByRole('dialog')).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

for (const exitCode of [0, 7]) {
  test(`last terminal exit ${exitCode} closes the pane and restores the conversation draft`, async () => {
    const fixture = await fixtureWindow(
      interactionState(await page.evaluate(() => window.cohort.bootstrap())),
    )
    try {
      const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
      await composer.fill('Draft retained after shell exit')
      await addWorkspaceTool(fixture, 'Terminal')
      const host = fixture.locator('.terminal-host:visible')
      await expect(host).toHaveAttribute('data-terminal-status', 'running')
      const id = (await host.getAttribute('data-terminal-id'))!
      await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
      await host.locator('.xterm-helper-textarea').focus()
      await expect(composer).toBeHidden()
      if (exitCode === 0) {
        await fixture.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
        await expect(
          fixture.getByRole('dialog', { name: 'Close Terminal?', exact: true }),
        ).toBeVisible()
      }
      await fixture.evaluate(
        ({ id, exitCode }) => Reflect.get(window.cohort, 'exitTerminal')(id, exitCode),
        { id, exitCode },
      )
      await expect(fixture.locator('.workbench-pane')).toBeHidden()
      await expect(fixture.locator('.terminal-host')).toHaveCount(0)
      await expect(fixture.getByRole('dialog')).toHaveCount(0)
      await expect(composer).toBeFocused()
      await expect(composer).toHaveValue('Draft retained after shell exit')
      if (exitCode)
        await expect(
          fixture.getByText(`Terminal exited with code ${exitCode}.`, { exact: true }),
        ).toBeVisible()
    } finally {
      await fixture.close()
    }
  })
}

test('four same-directory terminals retain their processes and an exited tab frees a slot', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const ids: string[] = []
    for (let index = 0; index < 4; index++) {
      await addWorkspaceTool(fixture, 'Terminal')
      const host = fixture.locator('.terminal-host:visible')
      await expect(host).toHaveAttribute('data-terminal-status', 'running')
      ids.push((await host.getAttribute('data-terminal-id'))!)
    }
    await addWorkspaceTool(fixture, 'Terminal')
    const fifth = fixture.locator('.terminal-host:visible')
    await expect(fifth.getByRole('alert')).toContainText('At most four terminals')
    const start = fifth.getByRole('button', { name: 'Start terminal', exact: true })
    await start.focus()
    await fixture.evaluate((id) => Reflect.get(window.cohort, 'exitTerminal')(id), ids[0]!)
    await expect(fixture.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
    await expect(fixture.getByRole('tab', { name: 'Terminal 5', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(start).toBeFocused()
    await start.click()
    await expect(fifth).toHaveAttribute('data-terminal-status', 'running')
    await expect(fixture.locator('.terminal-host[data-terminal-status="running"]')).toHaveCount(4)
    for (const id of ids.slice(1))
      await expect(fixture.locator(`.terminal-host[data-terminal-id="${id}"]`)).toHaveAttribute(
        'data-terminal-status',
        'running',
      )
  } finally {
    await fixture.close()
  }
})

test('tool pickers stay anchored to their own triggers for mouse, keyboard and window resize', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const tools = fixture.getByRole('button', { name: 'Workspace tools', exact: true })
    const menu = fixture.getByRole('menu', { name: 'Workspace tools', exact: true })
    const files = menu.getByRole('menuitem', { name: /^Files/ })
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await tools.click()
      await expectWorkspaceToolMenuAnchored(fixture, tools)
      await expect(files).toBeFocused()
      await fixture.screenshot({ path: testInfo.outputPath(`tools-menu-${theme}.png`) })
      await fixture.keyboard.press('Escape')
      await expect(menu).toBeHidden()
      await expect(tools).toBeFocused()
    }
    await tools.press('ArrowDown')
    await expectWorkspaceToolMenuAnchored(fixture, tools)
    await expect(files).toBeFocused()
    await fixture.keyboard.press('End')
    await expect(menu.getByRole('menuitem', { name: /^Git Diffs/ })).toBeFocused()
    await fixture.keyboard.press('Home')
    await expect(files).toBeFocused()
    await fixture.keyboard.press('Enter')
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const add = fixture.getByRole('button', { name: 'Add workspace tool', exact: true })
    await add.click()
    await expectWorkspaceToolMenuAnchored(fixture, add)
    await fixture.screenshot({ path: testInfo.outputPath('add-tool-menu.png') })
    await setWorkspaceWidth(fixture, 710)
    await expect(fixture.locator('.workspace-body')).toHaveAttribute(
      'data-workbench-mode',
      'compact',
    )
    await expectWorkspaceToolMenuAnchored(fixture, add)
    await fixture.screenshot({ path: testInfo.outputPath('add-tool-menu-compact.png') })
    await fixture.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(add).toBeFocused()
    await add.press('ArrowDown')
    await expectWorkspaceToolMenuAnchored(fixture, add)
    await expect(files).toBeFocused()
    await fixture.keyboard.press('Escape')
    await expect(add).toBeFocused()
    await add.press('Space')
    await expectWorkspaceToolMenuAnchored(fixture, add)
    await fixture.getByText('Explore your source', { exact: true }).click()
    await expect(menu).toBeHidden()
  } finally {
    await fixture.close()
  }
})

test('Files previews exact read-only source with tokens and safe text when reselecting its tab', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const content =
    '\t export const text: string = "<script>window.sourceExecuted=true</script>";  \r\n\r\n' +
    [
      'export interface Task {',
      '  id: string',
      '  title: string',
      '  complete: boolean',
      '}',
      '',
      'export const initialTask: Task = {',
      '  id: "welcome",',
      '  title: "Explore your workspace",',
      '  complete: false,',
      '}',
      '',
      'export function describe(task: Task): string {',
      '  return task.complete ? "Done" : task.title',
      '}',
      '',
    ].join('\r\n')
  state.projects[0]!.files = ['src/feature.ts', 'test/feature.ts', 'README.unknown'].map(
    (path) => ({ path, size: content.length }),
  )
  const fixture = await fixtureWindow(state, [], undefined, {
    fileContents: { 'src/feature.ts': content },
  })
  try {
    await openWorkspaceTool(fixture, 'Files')
    const tree = fixture.getByRole('tree', { name: 'Project files' })
    await expect(tree.getByRole('treeitem')).toHaveCount(3)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'reads')())).toEqual([])
    await tree.focus()
    await tree.press('Home')
    await tree.press('ArrowRight')
    await expect(tree.getByRole('treeitem', { name: 'src', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await tree.press('ArrowRight')
    await tree.press('Enter')
    await expect(fixture.locator('.workbench-code')).toHaveAttribute('data-highlighted', 'true')
    expect(await fixture.locator('.workbench-source code').textContent()).toBe(content)
    expect(await fixture.evaluate(() => Reflect.get(window, 'sourceExecuted'))).toBeUndefined()
    await fixture.getByRole('button', { name: 'Copy file content', exact: true }).click()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual([content])
    await openWorkspaceTool(fixture, 'Files')
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveCount(1)
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expect(
        fixture.getByRole('button', { name: 'New discussion', exact: true }),
      ).toBeEnabled()
      await fixture.screenshot({ path: testInfo.outputPath(`workbench-files-${theme}.png`) })
    }
    await openWorkbenchFile(fixture, 'README.unknown')
    await expect(fixture.locator('.workbench-preview-note')).toContainText(
      'not available for this file type',
    )
    await expect(fixture.locator('.workbench-readonly')).toHaveText('Read only')
  } finally {
    await fixture.close()
  }
})

test('actual workspace and Files breakpoints restore width and retain conversation DOM and draft', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    const draft = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await draft.fill('Retained workbench draft')
    await draft.evaluate((element) => {
      element.dataset.retained = 'yes'
    })
    await openWorkspaceTool(fixture, 'Files')
    await resizeWorkbench(fixture, 420)
    await openWorkbenchFile(fixture, 'feature.ts')
    await expect(fixture.locator('.workbench-files')).toHaveAttribute('data-compact', 'false')
    await expect(fixture.getByRole('tree', { name: 'Project files' })).toBeVisible()
    await resizeWorkbench(fixture, 419)
    await expect(fixture.locator('.workbench-files')).toHaveAttribute('data-compact', 'true')
    await expect(fixture.getByRole('tree', { name: 'Project files' })).toBeHidden()
    await fixture.getByRole('button', { name: 'Back to files', exact: true }).click()
    await expect(fixture.getByRole('textbox', { name: 'Filter project files' })).toBeFocused()
    // Keep the viewport asserts on either side of the fractional-DPI boundary.
    await setWorkspaceWidth(fixture, WORKBENCH_LIMITS.split + 1)
    await expect(fixture.locator('.workspace-body')).toHaveAttribute('data-workbench-mode', 'split')
    const handle = fixture.getByRole('separator', { name: 'Resize workspace tools', exact: true })
    await expect(handle).toBeVisible()
    await expect
      .poll(async () => Number(await handle.getAttribute('aria-valuenow')))
      .toBeCloseTo(WORKBENCH_LIMITS.minimum + 1, 0)
    await setWorkspaceWidth(fixture, WORKBENCH_LIMITS.split - 1)
    await expect(fixture.locator('.workspace-body')).toHaveAttribute(
      'data-workbench-mode',
      'compact',
    )
    await expect(draft).toBeHidden()
    await fixture.screenshot({ path: testInfo.outputPath('workbench-compact.png') })
    await setWorkspaceWidth(fixture, WORKBENCH_LIMITS.split + 1)
    await expect(fixture.locator('.workspace-body')).toHaveAttribute('data-workbench-mode', 'split')
    await setWorkspaceWidth(fixture, 1100)
    await expect(handle).toHaveAttribute('aria-valuenow', '419')
    await expect(draft).toHaveValue('Retained workbench draft')
    await expect(draft).toHaveAttribute('data-retained', 'yes')
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect(draft).toBeHidden()
    await fixture.getByRole('button', { name: 'Back to conversation', exact: true }).click()
    await expect(draft).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('a large indexed folder tree remains lazy and opening it performs no file reads', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.discussions = []
  state.projects[0]!.files = Array.from({ length: 10_000 }, (_, index) => ({
    path: `folder${Math.floor(index / 100)}/file${index % 100}.ts`,
    size: 20,
  }))
  const fixture = await fixtureWindow(state)
  try {
    await openWorkspaceTool(fixture, 'Files')
    const tree = fixture.getByRole('tree', { name: 'Project files' })
    await expect(tree.getByRole('treeitem')).toHaveCount(100)
    await tree.focus()
    await tree.press('Home')
    await tree.press('ArrowRight')
    await expect(tree.getByRole('treeitem')).toHaveCount(200)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'reads')())).toEqual([])
    await fixture.getByRole('textbox', { name: 'Filter project files' }).fill('folder99/file99')
    await expect(tree.getByRole('treeitem')).toHaveCount(2)
    await fixture.getByRole('button', { name: 'Clear file filter' }).click()
    await expect(tree.getByRole('treeitem')).toHaveCount(200)
  } finally {
    await fixture.close()
  }
})

test('terminal emulator and keyboard survive Files/Settings, with explicit cancel and close', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.evaluate((platform) => {
      document.documentElement.dataset.platform = platform
    }, process.platform)
    await openWorkspaceTool(fixture, 'Terminal')
    const host = fixture.locator('.terminal-host')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    const pid = await host.getAttribute('data-terminal-pid')
    const input = host.locator('.xterm-helper-textarea')
    await expect(host.locator('.terminal-emulator')).toContainText('Fixture terminal ready')
    await host.locator('.xterm').evaluate((element) => {
      element.setAttribute('data-retained', 'yes')
    })
    await openWorkspaceTool(fixture, 'Files')
    await fixture.getByRole('tab', { name: 'Terminal', exact: true }).click()
    await expect(host).toHaveAttribute('data-terminal-pid', pid!)
    await expect(host.locator('.xterm')).toHaveAttribute('data-retained', 'yes')
    await input.focus()
    await fixture.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await expect(fixture.locator('.settings-page')).toBeVisible()
    await expect(host).toBeHidden()
    await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(input).toBeFocused()
    await fixture.keyboard.press('Escape')
    await fixture.keyboard.press('Control+n')
    await fixture.keyboard.press('Tab')
    const writes = await fixture.evaluate(() => Reflect.get(window.cohort, 'terminalOperations')())
    expect(writes.filter((item: { type: string }) => item.type === 'start')).toHaveLength(1)
    expect(
      writes
        .filter((item: { type: string }) => item.type === 'write')
        .map((item: { data: string }) => item.data),
    ).toEqual(expect.arrayContaining(['\u001b', '\u000e', '\t']))
    await fixture.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+m' : 'Control+Shift+m')
    await expect(fixture.getByRole('button', { name: 'Terminal Tab focus mode' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await fixture.keyboard.press('Tab')
    await expect(input).not.toBeFocused()
    await fixture.screenshot({ path: testInfo.outputPath('workbench-terminal.png') })
    await fixture.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
    const dialog = fixture.getByRole('dialog', { name: 'Close Terminal?', exact: true })
    await expect(dialog.getByRole('button', { name: 'Keep running' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Keep running' }).click()
    await expect(host).toHaveAttribute('data-terminal-pid', pid!)
    await fixture.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
    await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'setTerminalCloseError')('Synthetic cleanup failed'),
    )
    await dialog.getByRole('button', { name: 'Stop and close' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Synthetic cleanup failed')
    await expect(host).toHaveAttribute('data-terminal-pid', pid!)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setTerminalCloseError')(null))
    await dialog.getByRole('button', { name: 'Stop and close' }).click()
    await expect(fixture.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  } finally {
    await fixture.close()
  }
})

test('macOS terminal renders with an installed Hack font available to the renderer', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.evaluate(async () => {
      document.documentElement.dataset.platform = 'darwin'
      // Alias one local glyph so this tests font selection without installing Nerd Fonts on CI.
      const font = new FontFace('Hack Nerd Font Mono', 'local("Arial"), local("ArialMT")', {
        unicodeRange: 'U+0041',
      })
      document.fonts.add(await font.load())
    })
    await openWorkspaceTool(fixture, 'Terminal')
    const host = fixture.locator('.terminal-host:visible')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    const rows = host.locator('.xterm-rows')
    await expect(rows).toContainText('Fixture terminal ready')
    await fixture.evaluate(
      (id) => {
        Reflect.get(window.cohort, 'emitTerminalOutput')(id, '\r\nA\r\n')
      },
      await host.getAttribute('data-terminal-id'),
    )
    const glyph = rows.getByText('A', { exact: true })
    await expect(glyph).toBeVisible()
    await glyph.evaluate((element) => element.setAttribute('data-hack-glyph', ''))
    const session = await fixture.context().newCDPSession(fixture)
    try {
      await session.send('DOM.enable')
      await session.send('CSS.enable')
      const { root } = await session.send('DOM.getDocument')
      const { nodeId } = await session.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: '[data-hack-glyph]',
      })
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
      expect(fonts.some((font) => font.familyName === 'Arial' && font.glyphCount > 0)).toBe(true)
    } finally {
      await session.detach()
    }
  } finally {
    await fixture.close()
  }
})

test('restoring multiple Terminal tabs auto-starts only the visible tab and keeps hidden tabs prepared until selected', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state)
  try {
    await openWorkspaceTool(fixture, 'Terminal')
    await expect(fixture.locator('.terminal-host:visible')).toHaveAttribute(
      'data-terminal-status',
      'running',
    )
    await addWorkspaceTool(fixture, 'Terminal')
    await expect(fixture.locator('.terminal-host:visible')).toHaveAttribute(
      'data-terminal-status',
      'running',
    )
    await expect
      .poll(() => fixture.evaluate(() => localStorage.getItem('cohort:workbench:v2')))
      .toContain('"ordinal":2')
    await fixture.reload()
    await expect(fixture.locator('.terminal-host')).toHaveCount(2)
    await expect(fixture.locator('.terminal-host:visible')).toHaveAttribute(
      'data-terminal-status',
      'running',
    )
    await expect(fixture.locator('.terminal-host[data-terminal-status="prepared"]')).toHaveCount(1)
    const operations = await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'terminalOperations')(),
    )
    expect(operations.filter((item: { type: string }) => item.type === 'start')).toHaveLength(1)
    const sourceId = state.projects[0]!.workspace!.id + '-head-refresh'
    state.projects[0]!.workspace!.id = sourceId
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect
      .poll(() =>
        fixture.evaluate(() =>
          Reflect.get(window.cohort, 'terminalOperations')()
            .filter((item: { type: string }) => item.type === 'refresh-context')
            .map((item: { scope: { sourceId: string } }) => item.scope.sourceId),
        ),
      )
      .toEqual([sourceId])
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'terminalOperations')().filter(
          (item: { type: string }) => item.type === 'start',
        ),
      ),
    ).toHaveLength(1)
    await fixture.getByRole('tab', { name: 'Terminal 1', exact: true }).click()
    await expect(fixture.locator('.terminal-host:visible')).toHaveAttribute(
      'data-terminal-status',
      'running',
    )
    await expect(fixture.locator('.terminal-host[data-terminal-status="running"]')).toHaveCount(2)
  } finally {
    await fixture.close()
  }
})

test('Files distinguishes highlight failure and limits without truncating or disabling copy', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const contents = {
    'empty.ts': '',
    'failure.ts': 'export const retained = "<script>neverExecute()</script>"\n',
    'large.ts': 'x'.repeat(256 * 1024 + 1),
    'lines.ts': 'const line = true\n'.repeat(5_000),
  }
  state.projects[0]!.files = Object.entries(contents).map(([path, content]) => ({
    path,
    size: content.length,
  }))
  const fixture = await fixtureWindow(state, [], undefined, { fileContents: contents })
  try {
    await fixture.evaluate(() => {
      const NativeWorker = window.Worker
      window.Worker = class extends NativeWorker {
        postMessage(): void {
          this.dispatchEvent(new ErrorEvent('error', { cancelable: true }))
        }
      }
    })

    await openWorkspaceTool(fixture, 'Files')
    for (const [path, content] of Object.entries(contents)) {
      await openWorkbenchFile(fixture, path)
      const source = fixture.locator('.workbench-source code')
      await expect(source).toBeAttached()
      await expect.poll(() => source.textContent()).toBe(content)
      const copy = fixture.getByRole('button', { name: 'Copy file content', exact: true })
      await expect(copy).toBeEnabled()
      await copy.click()
      if (path === 'failure.ts')
        await expect(fixture.locator('.workbench-preview-note')).toContainText(
          'Syntax highlighting failed',
        )
      if (path === 'large.ts')
        await expect(fixture.locator('.workbench-preview-note')).toContainText('256 KiB')
      if (path === 'lines.ts')
        await expect(fixture.locator('.workbench-preview-note')).toContainText('5,000-line')
    }
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual(
      Object.values(contents),
    )
  } finally {
    await fixture.close()
  }
})

test('four live terminals survive project switches and a visible limit failure can be retried', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const first = state.projects[0]!
  state.discussions = []
  state.projects = Array.from({ length: 5 }, (_, index) => {
    const project = structuredClone(first)
    project.id = `terminal-project-${index}`
    project.name = `Terminal project ${index}`
    project.path += `-${index}`
    if (project.workspace) {
      project.workspace.id = `terminal-source-${index}`
      project.workspace.path += `-${index}`
    }
    return project
  })
  state.activeProjectId = state.projects[0]!.id
  const fixture = await fixtureWindow(state)
  const select = async (index: number): Promise<void> => {
    await selectRecentProject(fixture, state.projects[index]!.id)
  }
  try {
    const pids: string[] = []
    for (let index = 0; index < 4; index++) {
      await select(index)
      await openWorkspaceTool(fixture, 'Terminal')
      const host = fixture.locator('.terminal-host:visible')
      await expect(host).toHaveAttribute('data-terminal-status', 'running')
      pids.push((await host.getAttribute('data-terminal-pid'))!)
    }
    await select(4)
    await openWorkspaceTool(fixture, 'Terminal')
    await expect(fixture.locator('.terminal-host:visible').getByRole('alert')).toContainText(
      'At most four terminals',
    )
    expect(
      await fixture
        .locator('.terminal-host[data-terminal-status="running"]')
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-terminal-pid')),
        ),
    ).toEqual(pids)
    await select(0)
    await expect(fixture.locator('.terminal-host:visible')).toHaveAttribute(
      'data-terminal-pid',
      pids[0]!,
    )
    await fixture.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
    await fixture.getByRole('button', { name: 'Stop and close', exact: true }).click()
    await select(4)
    const host = fixture.locator('.terminal-host:visible')
    const retry = host.getByRole('button', { name: 'Start terminal', exact: true })
    await expect(retry).toBeEnabled()
    await retry.click()
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    await expect(host.getByRole('alert')).toHaveCount(0)
    await expect(fixture.locator('.terminal-host[data-terminal-status="running"]')).toHaveCount(4)
  } finally {
    await fixture.close()
  }
})

test('canonical Files and Terminal order also drives keyboard tab navigation', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await openWorkspaceTool(fixture, 'Terminal')
    await openWorkspaceTool(fixture, 'Files')
    const tabs = fixture.getByRole('tablist', { name: 'Workspace tool tabs', exact: true })
    await expect(tabs.getByRole('tab')).toHaveText(['Files', 'Terminal'], { useInnerText: true })
    const files = tabs.getByRole('tab', { name: 'Files', exact: true })
    const terminal = tabs.getByRole('tab', { name: 'Terminal', exact: true })
    await files.focus()
    await files.press('End')
    await expect(terminal).toBeFocused()
    await expect(terminal).toHaveAttribute('aria-selected', 'true')
    await terminal.press('Home')
    await expect(files).toBeFocused()
    await expect(files).toHaveAttribute('aria-selected', 'true')
    await fixture.reload()
    await expect(tabs.getByRole('tab')).toHaveText(['Files', 'Terminal'], { useInnerText: true })
  } finally {
    await fixture.close()
  }
})

test('compact Files and temporary panes restore focus to visible controls without losing the prior region', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.approvals = [
    feedbackApproval('workbench-question', {
      projectId: state.projects[0]!.id,
      discussionId: state.discussions[0]!.id,
      kind: 'question',
      title: 'Workbench question',
      allowFreeform: true,
    }),
  ]
  const fixture = await fixtureWindow(state)
  try {
    const answer = fixture.getByRole('textbox', {
      name: 'Freeform answer Workbench question',
      exact: true,
    })
    await answer.fill('Keep this pending answer')
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Remember this conversation target')
    await openWorkspaceTool(fixture, 'Files')
    await resizeWorkbench(fixture, 419)
    const filter = fixture.getByRole('textbox', { name: 'Filter project files', exact: true })
    await filter.fill('feature.ts')
    const tree = fixture.getByRole('tree', { name: 'Project files', exact: true })
    await tree.focus()
    await tree.press('Home')
    await tree.press('Enter')
    const back = fixture.getByRole('button', { name: 'Back to files', exact: true })
    await expect(back).toBeFocused()
    await back.click()
    await expect(filter).toBeFocused()
    await fixture.getByRole('button', { name: 'Clear file filter', exact: true }).click()
    await expect(filter).toHaveValue('')
    await expect(filter).toBeFocused()
    await resizeWorkbench(fixture, 420)
    await openWorkbenchFile(fixture, 'feature.ts')
    await filter.focus()
    await setWorkspaceWidth(fixture, 770)
    await expect(back).toBeFocused()
    await back.click()
    await setWorkspaceWidth(fixture, 1000)
    await openWorkbenchFile(fixture, 'feature.ts')
    await composer.focus()
    await setWorkspaceWidth(fixture, 770)
    await expect(composer).toBeFocused()
    await setWorkspaceWidth(fixture, 1000)
    await filter.fill('feature')
    await openWorkspaceTool(fixture, 'Git Diffs')
    await fixture.getByRole('button', { name: 'Close Git Diffs tab', exact: true }).click()
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toBeFocused()
    await expect(filter).toHaveValue('feature')
    await fixture.getByRole('button', { name: 'Hide workspace tools', exact: true }).click()
    await expect(composer).toBeFocused()
    const approvals = fixture.getByRole('region', { name: 'Pending approvals', exact: true })
    await expect(approvals).toBeVisible()
    await openWorkspaceTool(fixture, 'Files')
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect(approvals).toBeHidden()
    await fixture.getByRole('button', { name: 'Back to conversation', exact: true }).click()
    await expect(approvals).toBeVisible()
    await expect(composer).toHaveValue('Remember this conversation target')
    await expect(answer).toHaveValue('Keep this pending answer')
    await openWorkspaceTool(fixture, 'Files')
    const restore = fixture.getByRole('button', { name: 'Restore split view', exact: true })
    await expect(restore).toHaveAttribute('aria-pressed', 'true')
    await restore.click()
    await expect(approvals).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('a maximized window resizes both sides of the split and retains the wide tool width', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Uses native Windows window maximization.')
  const nativeWindow = await application.browserWindow(page)
  const workspace = page.locator('.workspace')
  const handle = page.getByRole('separator', { name: 'Resize workspace tools', exact: true })
  const tools = page.getByRole('complementary', { name: 'Workspace tools', exact: true })
  const chat = page.locator('.work-area')
  const draft = page.getByRole('textbox', { name: 'Message', exact: true })
  const workspaceWidth = () =>
    workspace.evaluate((element) => element.getBoundingClientRect().width)
  const expectSplit = async (toolWidth: number) => {
    const available = await workspaceWidth()
    await expect.poll(async () => (await tools.boundingBox())?.width).toBeCloseTo(toolWidth, 0)
    await expect
      .poll(async () => (await chat.boundingBox())?.width)
      .toBeCloseTo(available - toolWidth - 1, 0)
    await expect
      .poll(async () => (await page.locator('.workbench-header').boundingBox())?.width)
      .toBeCloseTo(toolWidth, 0)
  }
  const maximize = async () => {
    await nativeWindow.evaluate((window) => window.maximize())
    await expect.poll(() => nativeWindow.evaluate((window) => window.isMaximized())).toBe(true)
    await nativeWindow.evaluate((window) => {
      // Exercise a wide CSS viewport even on a small Windows test display.
      const [width] = window.getContentSize()
      window.webContents.setZoomFactor(Math.min(1, width / 1500))
    })
    await expect.poll(workspaceWidth).toBeGreaterThan(1251)
  }

  await nativeWindow.evaluate((window) => window.setContentSize(1100, 720))
  await expect.poll(() => page.evaluate(() => Math.abs(innerWidth - 1100))).toBeLessThanOrEqual(1)
  const normalWidth = await workspaceWidth()
  await newTopic('Status filter')
  await draft.fill('Review edge cases in the status filter.')
  await openWorkspaceTool(page, 'Files')
  await openWorkbenchFile(page, 'feature.ts')
  await expectSplit(WORKBENCH_LIMITS.initial)

  await maximize()
  await resizeWorkbench(page, 900)
  await expectSplit(900)
  await page.screenshot({ path: testInfo.outputPath('maximized-wide-tools.png') })
  await handle.press('End')
  await expectSplit((await workspaceWidth()) - WORKBENCH_LIMITS.conversation - 1)
  await expect(
    page.getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toBeInViewport()
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeInViewport()
  await handle.press('Home')
  await expectSplit(WORKBENCH_LIMITS.minimum)
  await resizeWorkbench(page, 900)
  await expectSplit(900)

  await page.reload()
  await expectSplit(900)
  await expect(draft).toHaveValue('Review edge cases in the status filter.')
  await nativeWindow.evaluate((window) => {
    window.unmaximize()
    window.webContents.setZoomFactor(1)
  })
  await expect.poll(workspaceWidth).toBeCloseTo(normalWidth, 0)
  await expectSplit(normalWidth - WORKBENCH_LIMITS.conversation - 1)
  await page.screenshot({ path: testInfo.outputPath('restored-window-split.png') })
  await maximize()
  await expectSplit(900)
})
