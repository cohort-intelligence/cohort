import { expect, type Locator, type Page } from '@playwright/test'
import { fileAncestors } from '../../src/renderer/workbench/file-tree'

export async function expectWorkspaceToolMenuAnchored(
  page: Page,
  trigger: Locator,
  name = 'Workspace tools',
): Promise<void> {
  const menu = page.getByRole('menu', { name, exact: true })
  await expect(menu).toBeVisible()
  const anchor = await trigger.boundingBox()
  const panel = await menu.boundingBox()
  if (!anchor || !panel) throw new Error('Workspace tool trigger or menu has no layout bounds.')
  expect(panel.y).toBeCloseTo(anchor.y + anchor.height + 6, 0)
  expect(panel.x + panel.width).toBeCloseTo(anchor.x + anchor.width, 0)
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  expect(panel.x).toBeGreaterThanOrEqual(8)
  expect(panel.y + panel.height).toBeLessThanOrEqual(viewport.height - 8)
  expect(panel.x + panel.width).toBeLessThanOrEqual(viewport.width - 8)
}

export async function expectWorkspaceTabsContained(page: Page): Promise<void> {
  const tabs = page.getByRole('tablist', { name: 'Workspace tool tabs', exact: true })
  await expect(tabs).toBeVisible()
  await expect
    .poll(() =>
      tabs.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const clipped: string[] = []
        const detachedClose: string[] = []
        for (const tab of element.querySelectorAll<HTMLElement>('.workbench-tab:not([hidden])')) {
          const button = tab.querySelector<HTMLButtonElement>('[role="tab"]')
          const close = tab.querySelector<HTMLButtonElement>('.workbench-tab-close')
          if (!button || !close) throw new Error('A tab is missing its selection or close control.')
          const capsule = tab.getBoundingClientRect()
          const label = button.getBoundingClientRect()
          const control = close.getBoundingClientRect()
          const name = button.getAttribute('aria-label')
          if (!name) throw new Error('A tab is missing its accessible name.')
          if (capsule.left < bounds.left - 1 || capsule.right > bounds.right + 1) clipped.push(name)
          if (
            label.left < capsule.left - 1 ||
            label.right > control.left + 1 ||
            control.right > capsule.right + 1 ||
            control.width < 24 ||
            control.height < 24
          )
            detachedClose.push(name)
        }
        return {
          scrolling: element.scrollWidth > element.clientWidth + 1,
          clipped,
          detachedClose,
        }
      }),
    )
    .toEqual({ scrolling: false, clipped: [], detachedClose: [] })
}

export async function openWorkspaceTool(
  page: Page,
  tool: 'Files' | 'Terminal' | 'Git Diffs',
): Promise<void> {
  const name = tool === 'Terminal' ? /^Terminal(?: \d+)?$/ : tool
  const tab = page.getByRole('tab', { name, exact: true }).first()
  if (await tab.count()) {
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    return
  }
  const more = page.getByRole('button', { name: 'Show hidden workspace tabs', exact: true })
  if (
    (await page.getByRole('tab', { name, exact: true, includeHidden: true }).count()) &&
    (await more.isVisible())
  ) {
    const label = await page
      .getByRole('tab', { name, exact: true, includeHidden: true })
      .first()
      .getAttribute('aria-label')
    if (!label) throw new Error('Workspace tool tab has no accessible label.')
    await more.click()
    await page
      .getByRole('menu', { name: 'Hidden workspace tabs', exact: true })
      .getByRole('menuitem', { name: label, exact: true })
      .click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    return
  }
  await addWorkspaceTool(page, tool)
}

export async function addWorkspaceTool(
  page: Page,
  tool: 'Files' | 'Terminal' | 'Git Diffs',
): Promise<void> {
  const trigger = page
    .getByRole('button', { name: 'Workspace tools', exact: true })
    .or(page.getByRole('button', { name: 'Add workspace tool', exact: true }))
    .filter({ visible: true })
    .first()
  await trigger.click()
  await expectWorkspaceToolMenuAnchored(page, trigger)
  const previous = await page
    .locator('.workbench-pane [role="tabpanel"]')
    .evaluateAll((panels) => panels.map((panel) => panel.id))
  const tabs = page.getByRole('tablist', { name: 'Workspace tool tabs', exact: true })
  await page.getByRole('menuitem', { name: new RegExp(`^${tool}`) }).click()
  const selected = tabs.getByRole('tab', { selected: true })
  if (tool === 'Terminal') {
    await expect
      .poll(async () => {
        const panel = await selected.getAttribute('aria-controls')
        return panel !== null && !previous.includes(panel)
      })
      .toBe(true)
  } else {
    await expect(
      page.getByRole('tab', { name: tool, exact: true, includeHidden: true }),
    ).toHaveCount(1)
  }
  await expect(selected).toHaveAccessibleName(new RegExp(`^${tool}(?: \\d+)?$`))
}

export async function openWorkbenchFile(page: Page, path: string): Promise<void> {
  const tree = page.getByRole('tree', { name: 'Project files', exact: true })
  for (const folder of fileAncestors(path)) {
    const item = tree.getByRole('treeitem', { name: folder, exact: true })
    if ((await item.getAttribute('aria-expanded')) === 'false')
      await item.locator(':scope > .file-tree-row').click()
  }
  await tree.getByRole('treeitem', { name: path, exact: true }).locator('.file-tree-row').click()
}

export async function setWorkspaceWidth(page: Page, width: number): Promise<void> {
  const navigation = await page
    .locator('.workspace')
    .evaluate((element) => innerWidth - element.getBoundingClientRect().width)
  await page.setViewportSize({ width: Math.round(width + navigation), height: 800 })
  await expect
    .poll(() =>
      page.locator('.workspace').evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBeCloseTo(width, 0)
}

export async function resizeWorkbench(page: Page, width: number): Promise<void> {
  const handle = page.getByRole('separator', { name: 'Resize workspace tools', exact: true })
  const current = Number(await handle.getAttribute('aria-valuenow'))
  const bounds = await handle.boundingBox()
  if (!bounds) throw new Error('Workbench resize handle is not visible.')
  const x = bounds.x + bounds.width / 2
  await page.mouse.move(x, bounds.y + 120)
  await page.mouse.down()
  await page.mouse.move(x + current - width, bounds.y + 120)
  await page.mouse.up()
  await expect(handle).toHaveAttribute('aria-valuenow', String(width))
}
