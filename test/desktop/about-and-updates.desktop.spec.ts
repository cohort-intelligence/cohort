import { expect, type Page, type TestInfo } from '@playwright/test'
import {
  initialUpdateState,
  type UpdateRelease,
  type UpdateState,
} from '../../src/shared/app-updates'
import { updateAppInfo } from '../support/app-updates'
import { feedbackState } from '../support/feedback'
import { test } from '../support/feedback-test'
import { openSettings, setAppearance } from '../support/settings'

const installerName = 'cohort-0.2.0-win-x64-Setup.exe'
const downloadUrl = `${updateAppInfo.releasesUrl}/download/v0.2.0`
const guideUrl = 'https://example.com/upgrade-guide'
const release: UpdateRelease = {
  version: '0.2.0',
  tagName: 'v0.2.0',
  name: 'cohort 0.2.0',
  notes: [
    '## Highlights',
    '- **Faster startup**',
    '- [Upgrade guide](https://example.com/upgrade-guide)',
    '- [Unsafe link](javascript:void%280%29)',
    '',
    '<script>document.documentElement.dataset.aboutScriptRan = "true"</script>',
    '',
    '<img alt="Raw HTML image" src="data:," onerror="document.documentElement.dataset.aboutScriptRan = \'true\'">',
  ].join('\n'),
  publishedAt: '2026-12-13T10:00:00Z',
  releaseUrl: `${updateAppInfo.releasesUrl}/tag/v0.2.0`,
  recommendedAsset: {
    name: installerName,
    url: `${downloadUrl}/${installerName}`,
    size: 1_048_576,
  },
  checksumsUrl: `${downloadUrl}/SHA256SUMS.txt`,
}
const idle = initialUpdateState(updateAppInfo.version)
const available: UpdateState = {
  ...idle,
  status: 'available',
  latest: release,
  checkedAt: Date.UTC(2026, 11, 13, 12),
}

function aboutState(update = idle) {
  return { ...feedbackState(), appInfo: updateAppInfo, update }
}

async function commands(page: Page, type: string) {
  return page.evaluate(
    (type) =>
      Reflect.get(window.cohort, 'commands')().filter(
        (command: { type: string }) => command.type === type,
      ),
    type,
  )
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`) })
}

for (const [theme, width, height] of [
  ['light', 1380, 900],
  ['dark', 900, 620],
] as const) {
  test(`shows lowercase dev identity and copies diagnostics (${theme}, ${width}px)`, async ({
    openFeedback,
  }, info) => {
    const page = await openFeedback(aboutState())
    await page.setViewportSize({ width, height })
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const settings = await openSettings(page, 'global', 'about')
    const about = settings.getByRole('tabpanel', { name: 'About' })
    await expect(about.getByRole('heading', { name: 'About' })).toBeVisible()
    await expect(about.getByText('cohort', { exact: true })).toBeVisible()
    await expect(about.getByText('v0.1.0', { exact: true })).toBeVisible()
    await expect(about.getByText('Dev', { exact: true })).toBeVisible()
    await expect(about.getByText('License: Apache-2.0', { exact: true })).toBeVisible()
    await expect(about.getByRole('heading', { name: 'Environment' })).toBeVisible()
    for (const value of ['win32 / x64', '10.0.26100', '42.0.0', '148.0.0.0', '24.0.0']) {
      await expect(about.getByText(value, { exact: true })).toBeVisible()
    }
    await capture(page, info, 'about-lowercase-brand')
    const copy = about.getByRole('button', { name: 'Copy diagnostics', exact: true })
    await copy.focus()
    await expect(copy).toBeFocused()
    await copy.press('Enter')
    await expect(about.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
    expect(await commands(page, 'copy')).toEqual([
      {
        type: 'copy',
        text: 'cohort 0.1.0 (dev)\nPlatform: win32 / x64 (OS 10.0.26100)\nElectron: 42.0.0\nChromium: 148.0.0.0\nNode.js: 24.0.0',
      },
    ])
    await capture(page, info, 'about-copied-diagnostics')
    await expect(copy).toBeVisible()
  })
}

test('shows the update dot on both sidebar sizes and the About tab without changing their names', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(aboutState(available))
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true })
  await expect(settingsButton).toHaveAttribute('data-update-available', 'true')
  await expect(settingsButton.locator('.update-indicator')).toBeVisible()
  await capture(page, info, 'update-dot-expanded')
  await page.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Expand project navigation', exact: true }),
  ).toBeVisible()
  await expect(settingsButton).toHaveAttribute('data-update-available', 'true')
  await expect(settingsButton.locator('.update-indicator')).toBeVisible()
  await capture(page, info, 'update-dot-collapsed')
  const settings = await openSettings(page, 'global', 'about')
  const aboutTab = settings.getByRole('tab', { name: 'About', exact: true })
  await expect(aboutTab).toHaveAttribute('data-update-available', 'true')
  await expect(aboutTab.locator('.update-indicator')).toBeVisible()
})

test('checks manually, renders safe Markdown and routes update actions through the bridge', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(aboutState())
  const settings = await openSettings(page, 'global', 'about')
  const about = settings.getByRole('tabpanel', { name: 'About' })
  const aboutTab = settings.getByRole('tab', { name: 'About', exact: true })
  const check = about.getByRole('button', { name: 'Check for updates', exact: true })
  await expect(aboutTab.locator('.update-indicator')).toHaveCount(0)
  await page.evaluate((result) => {
    Reflect.get(window.cohort, 'setUpdateCheckResult')(result)
    Reflect.get(window.cohort, 'setUpdateCheckBlocked')(true)
  }, available)
  await capture(page, info, '01-update-idle')
  await check.click()
  await expect(about.getByRole('status').first()).toHaveText('Checking for updates...')
  await expect(check).toBeDisabled()
  await capture(page, info, '02-update-checking')
  await page.evaluate(() => Reflect.get(window.cohort, 'setUpdateCheckBlocked')(false))
  await expect(about.getByRole('status').first()).toContainText('Update available: v0.2.0')
  await expect(aboutTab).toHaveAttribute('data-update-available', 'true')
  await expect(check).toBeEnabled()
  expect(await commands(page, 'check-for-updates')).toEqual([{ type: 'check-for-updates' }])

  const notes = about.getByLabel('Release notes')
  await expect(notes.getByRole('heading', { name: 'Highlights' })).toBeVisible()
  await expect(notes.locator('strong')).toHaveText('Faster startup')
  await expect(notes.getByText('Unsafe link', { exact: true })).toBeVisible()
  await expect(notes.getByRole('link')).toHaveCount(1)
  await expect(notes.locator('script, img, [onerror]')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-about-script-ran', 'true')

  await capture(page, info, '03-update-available')
  const initialUrl = page.url()
  await notes.getByRole('link', { name: 'Upgrade guide', exact: true }).click()
  expect(page.url()).toBe(initialUrl)
  const actions = [
    [`Download ${installerName} (1.0 MB)`, `${downloadUrl}/${installerName}`],
    ['View release on GitHub', release.releaseUrl],
    ['SHA-256 checksums', release.checksumsUrl],
    ['GitHub repository', updateAppInfo.repositoryUrl],
    ['Releases', updateAppInfo.releasesUrl],
    ['Report an issue', updateAppInfo.issuesUrl],
    ['License (Apache-2.0)', updateAppInfo.licenseUrl],
  ] as const
  for (const [name] of actions) await about.getByRole('button', { name, exact: true }).click()
  expect(await commands(page, 'open-url')).toEqual(
    [guideUrl, ...actions.map(([, url]) => url)].map((url) => ({ type: 'open-url', url })),
  )
})

test('reports up-to-date and error results without blocking retries', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(aboutState())
  const settings = await openSettings(page, 'global', 'about')
  const about = settings.getByRole('tabpanel', { name: 'About' })
  const check = about.getByRole('button', { name: 'Check for updates', exact: true })
  await check.click()
  await expect(
    about
      .getByRole('status')
      .filter({ hasText: /^cohort is up to date\. No published releases yet\./ }),
  ).toBeVisible()
  await expect(check).toBeEnabled()
  await capture(page, info, '04-update-up-to-date')

  const error = 'GitHub Releases rate limit reached. Try again later or open GitHub Releases.'
  await page.evaluate((error) => Reflect.get(window.cohort, 'setUpdateCheckError')(error), error)
  await check.click()
  await expect(about.getByRole('alert')).toHaveText(error)
  await expect(check).toBeEnabled()
  await expect(about.getByRole('checkbox', { name: 'Check for updates on startup' })).toBeEnabled()
  await capture(page, info, '05-update-error')
})

test('saves the startup preference and leaves About usable with a global settings error', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(aboutState())
  const settings = await openSettings(page, 'global', 'about')
  const about = settings.getByRole('tabpanel', { name: 'About' })
  const startup = about.getByRole('checkbox', { name: 'Check for updates on startup', exact: true })
  await expect(startup).toBeChecked()
  await startup.uncheck()
  await expect(startup).not.toBeChecked()
  await expect(startup).toBeEnabled()
  expect(await commands(page, 'save-update-check')).toEqual([
    { type: 'save-update-check', checkForUpdatesOnStartup: false },
  ])
  await capture(page, info, 'startup-preference-saved')

  await page.evaluate(async () => {
    const state = await window.cohort.bootstrap()
    if (!state.settings) throw new Error('Expected global settings in the fixture')
    Reflect.get(
      window.cohort,
      'setSnapshot',
    )({
      ...state,
      settings: { ...state.settings, globalError: 'Invalid global settings YAML' },
    })
  })
  await expect(startup).toBeDisabled()
  await expect(startup).not.toBeChecked()
  await expect(about.getByText('v0.1.0', { exact: true })).toBeVisible()
  for (const name of ['Copy diagnostics', 'GitHub repository', 'Check for updates']) {
    await expect(about.getByRole('button', { name, exact: true })).toBeEnabled()
  }
  await about.getByRole('button', { name: 'Check for updates', exact: true }).click()
  await expect(
    about
      .getByRole('status')
      .filter({ hasText: /^cohort is up to date\. No published releases yet\./ }),
  ).toBeVisible()
  await capture(page, info, 'startup-disabled-by-settings-error')
})
