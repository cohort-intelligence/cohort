import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { isDesktopHeadless } from './desktop'

export async function rendererWindow(
  application: ElectronApplication,
  preload: string,
): Promise<Page> {
  const opened = application.waitForEvent('window')
  await application.evaluate(
    async ({ BrowserWindow }, { preload, html, partition, headless }) => {
      const window = new BrowserWindow({
        show: !headless,
        width: 1440,
        height: 1000,
        webPreferences: {
          backgroundThrottling: !headless,
          preload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition,
        },
      })
      await window.loadFile(html)
    },
    {
      preload,
      html: resolve('out/renderer/index.html'),
      partition: `renderer-${randomUUID()}`,
      headless: isDesktopHeadless(),
    },
  )
  const fixture = await opened
  await fixture.waitForLoadState('domcontentloaded')
  await expect(fixture.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
  return fixture
}

export async function selectApproval(page: Page, id: string): Promise<void> {
  const card = page.locator('.approval-card')
  if ((await card.getAttribute('data-approval-id')) === id) return
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const index = snapshot.approvals.findIndex((approval) => approval.id === id)
  if (index < 0) throw new Error(`Approval is no longer pending: ${id}`)
  const previous = page.getByRole('button', { name: 'Previous approval', exact: true })
  while (await previous.isEnabled()) await previous.click()
  for (let offset = 0; offset < index; offset++) {
    await page.getByRole('button', { name: 'Next approval', exact: true }).click()
  }
  await expect(card).toHaveAttribute('data-approval-id', id)
}
