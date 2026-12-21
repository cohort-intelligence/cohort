import { expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { WorkspaceStore } from '../../src/main/workspace/store'
import { BRAND } from '../../src/shared/brand'
import { desktopEnvironment, isDesktopHeadless, launchDesktop } from '../support/desktop'
import { setAppearance } from '../support/settings'

const execute = promisify(execFile)

async function brandStrokeCount(brand: Locator, theme: 'light' | 'dark'): Promise<number> {
  return brand.page().evaluate(
    async ({ bytes, dark }) => {
      const image = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
      )
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      image.close()
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      const remaining = new Set<number>()
      for (let index = 0; index < canvas.width * canvas.height; index++) {
        const brightness = pixels[index * 4]! + pixels[index * 4 + 1]! + pixels[index * 4 + 2]!
        if (dark ? brightness >= 384 : brightness <= 384) remaining.add(index)
      }
      let components = 0
      while (remaining.size) {
        const first = remaining.values().next().value!
        remaining.delete(first)
        const pending = [first]
        components++
        while (pending.length) {
          const index = pending.pop()!
          const column = index % canvas.width
          const row = Math.floor(index / canvas.width)
          for (let deltaRow = -1; deltaRow <= 1; deltaRow++) {
            for (let deltaColumn = -1; deltaColumn <= 1; deltaColumn++) {
              const nextColumn = column + deltaColumn
              const nextRow = row + deltaRow
              if (
                nextColumn < 0 ||
                nextColumn >= canvas.width ||
                nextRow < 0 ||
                nextRow >= canvas.height
              )
                continue
              const neighbor = nextRow * canvas.width + nextColumn
              if (remaining.delete(neighbor)) pending.push(neighbor)
            }
          }
        }
      }
      return components
    },
    { bytes: [...(await brand.screenshot({ animations: 'disabled' }))], dark: theme === 'dark' },
  )
}

test('startup connects automatically and tray residency retains drafts and a live workspace', async () => {
  const headless = isDesktopHeadless()
  const directory = await mkdtemp(join(tmpdir(), 'cohort-tray-'))
  const data = join(directory, 'data')
  const source = join(directory, 'source')
  const env: Record<string, string> = { COHORT_DATA_DIR: data, COHORT_PROJECT_DIR: source }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'COHORT_DATA_DIR' && key !== 'COHORT_PROJECT_DIR')
      env[key] = value
  }
  delete env.ELECTRON_RUN_AS_NODE
  let application: ElectronApplication | undefined
  try {
    await mkdir(source)
    await writeFile(join(source, 'example.txt'), 'Disposable tray fixture.\n')
    application = await launchDesktop({ args: [resolve('out/main/index.js')], env })
    const page = await application.firstWindow()
    const child = application.process()
    await expect(page.locator('.header-title > .header-folder')).toHaveText('source')
    await expect(
      page.locator('.sidebar').getByRole('button', { name: 'New discussion', exact: true }),
    ).toBeVisible()
    await expect(page).toHaveTitle(BRAND.displayName)
    expect(await application.evaluate(({ app }) => app.getName())).toBe(
      process.platform === 'darwin' ? 'Cohort Dev' : BRAND.displayName,
    )
    expect(await application.evaluate(({ app }) => app.getPath('userData'))).toBe(data)
    const brand = page.locator('.brand').getByRole('img', { name: BRAND.displayName })
    const nativeWindow = await application.browserWindow(page)
    const visible = () => nativeWindow.evaluate((window) => window.isVisible())
    await expect.poll(visible).toBe(!headless)
    for (const theme of ['light', 'dark'] as const) {
      await setAppearance(page, theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const [width, height] of [
        [1380, 900],
        [900, 620],
      ] as const) {
        await nativeWindow.evaluate((window, size) => window.setSize(size.width, size.height), {
          width,
          height,
        })
        if (width === 900) {
          await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(900)
          await page.getByRole('separator', { name: 'Resize project navigation' }).press('Home')
        }
        await expect(brand).toBeVisible()
        expect(
          await brand.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            const sidebar = element.closest('.navigation-pane')!.getBoundingClientRect()
            const style = getComputedStyle(element)
            return (
              bounds.left >= sidebar.left &&
              bounds.right <= sidebar.right &&
              bounds.bottom <= sidebar.bottom &&
              style.maskImage !== 'none' &&
              style.backgroundColor === style.color
            )
          }),
        ).toBe(true)
        const compact =
          process.platform === 'darwin' &&
          Number(
            await page
              .getByRole('separator', { name: 'Resize project navigation' })
              .getAttribute('aria-valuenow'),
          ) <= 210
        await expect.poll(() => brandStrokeCount(brand, theme)).toBe(compact ? 2 : 7)
        await page.screenshot({ path: test.info().outputPath(`cohort-${theme}-${width}.png`) })
        await page.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
        const symbol = page
          .locator('.brand-collapsed')
          .getByRole('img', { name: BRAND.displayName })
        await expect(symbol).toBeVisible()
        await expect.poll(() => brandStrokeCount(symbol, theme)).toBe(2)
        await page.screenshot({
          path: test.info().outputPath(`cohort-${theme}-${width}-collapsed.png`),
        })
        await page.getByRole('button', { name: 'Expand project navigation', exact: true }).click()
      }
    }
    await nativeWindow.evaluate((window) => window.setSize(1380, 900))
    await setAppearance(page, 'system')
    await expect
      .poll(async () => (await page.evaluate(() => window.cohort.bootstrap())).connection.status)
      .not.toBe('disconnected')
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Keep this draft while Cohort is in the tray.')

    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.close()
    })
    await expect.poll(visible).toBe(false)
    expect(page.isClosed()).toBe(false)
    expect(child.exitCode).toBeNull()
    const background = await page.evaluate(async () => {
      const snapshot = await window.cohort.bootstrap()
      if (!snapshot.activeProjectId) throw new Error('Missing tray fixture project.')
      return window.cohort.command({
        type: 'create-discussion',
        projectId: snapshot.activeProjectId,
        title: 'Created while Cohort is hidden',
      })
    })
    expect(
      background.discussions.some((item) => item.title === 'Created while Cohort is hidden'),
    ).toBe(true)

    await application.evaluate(({ app }) => app.emit('activate'))
    await expect.poll(visible).toBe(!headless)
    await expect(composer).toBeVisible()
    await expect(composer).toHaveValue('Keep this draft while Cohort is in the tray.')
    expect(await application.windows()).toHaveLength(1)

    if (!headless) {
      await nativeWindow.evaluate((window) => window.minimize())
      await expect.poll(visible).toBe(false)
    }
    const executable = await application.evaluate(() => process.execPath)
    await execute(executable, [resolve('out/main/index.js')], {
      env: desktopEnvironment(env),
      timeout: 30_000,
    })
    await expect
      .poll(() =>
        application!.evaluate(({ BrowserWindow }) => ({
          count: BrowserWindow.getAllWindows().length,
          visible: BrowserWindow.getAllWindows()[0]!.isVisible(),
          minimized: BrowserWindow.getAllWindows()[0]!.isMinimized(),
        })),
      )
      .toEqual({ count: 1, visible: !headless, minimized: false })
    await expect(composer).toHaveValue('Keep this draft while Cohort is in the tray.')
    expect(child.exitCode).toBeNull()
    await application.close()
    application = undefined
    await expect.poll(() => child.exitCode).toBe(0)
    const saved = await new WorkspaceStore(data).load()
    expect(saved.discussions.some((item) => item.title === 'Created while Cohort is hidden')).toBe(
      true,
    )
  } finally {
    if (application) await application.close()
    await rm(directory, { recursive: true, force: true })
  }
})
