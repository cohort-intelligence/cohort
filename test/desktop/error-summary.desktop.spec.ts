import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState } from '../support/feedback'
import { openSettings, setAppearance } from '../support/settings'
import { initialModelConnections, type ModelConnection } from '../../src/shared/model-connections'

const raw =
  'Request models.list failed with message: GenericFailure, ' +
  JSON.stringify({
    kind: 'http',
    status: 403,
    statusText: 'Forbidden',
    body: 'unauthorized: not authorized to use this Copilot feature\n',
    hasRequestId: true,
    headers: [
      ['content-type', 'text/plain; charset=utf-8'],
      ['x-github-request-id', 'FIXTURE:0000:000000:000000:00000000'],
      ['strict-transport-security', 'max-age=31536000'],
    ],
  })
const summary =
  'This account is not authorized to use this provider or feature (HTTP 403). Check the subscription or sign in with another account.'
const plain = 'Check the native Claude Code sign-in.'

test('provider and discussion failures show one actionable sentence and keep the original behind details in both themes', async ({
  openFeedback,
}, info) => {
  const snapshot = feedbackState()
  snapshot.modelConnections = initialModelConnections().map(
    (entry): ModelConnection =>
      entry.provider === 'copilot'
        ? { ...entry, status: 'error', authenticated: false, error: raw }
        : entry.provider === 'claude-code'
          ? { ...entry, status: 'error', authenticated: false, error: plain }
          : entry,
  )
  snapshot.connection = { status: 'error', authenticated: false, error: raw, models: [] }
  snapshot.discussions[0]!.error = raw
  const page = await openFeedback(snapshot)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize(
      theme === 'light' ? { width: 1280, height: 760 } : { width: 760, height: 620 },
    )
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    const notice = page.locator('.conversation').getByRole('alert')
    await expect(notice.locator(':scope > span')).toHaveText(`Discussion error: ${summary}`)
    await expect(notice.locator('pre')).not.toBeVisible()
    await page.screenshot({ path: info.outputPath(`discussion-error-${theme}.png`), scale: 'css' })
    const details = notice.getByText('Error details', { exact: true })
    await details.focus()
    await page.keyboard.press('Enter')
    await expect(notice.locator('pre')).toBeVisible()
    await expect(notice.locator('pre')).toHaveText(raw)
    expect(await notice.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await page.screenshot({
      path: info.outputPath(`discussion-error-${theme}-details.png`),
      scale: 'css',
    })
    await page.keyboard.press('Enter')
    await expect(notice.locator('pre')).not.toBeVisible()

    const settings = await openSettings(page, 'global', 'providers')
    const accounts = settings.getByRole('region', { name: 'Built-in accounts', exact: true })
    const rows = accounts.getByRole('listitem')
    const copilot = rows.filter({ hasText: 'GitHub Copilot' })
    await expect(copilot.getByRole('status')).toHaveText('Connection failed')
    const failure = copilot.getByRole('alert')
    await expect(failure.locator(':scope > span')).toHaveText(summary)
    await expect(failure.locator('pre')).not.toBeVisible()
    await expect(failure).not.toContainText('x-github-request-id', { useInnerText: true })
    // A short human-written failure keeps its existing single-paragraph form.
    const unchanged = rows.filter({ hasText: 'Claude Code' }).getByRole('alert')
    await expect(unchanged).toHaveText(plain)
    expect(await unchanged.evaluate((element) => element.tagName)).toBe('P')
    await expect(unchanged.locator('details')).toHaveCount(0)
    await accounts.screenshot({
      path: info.outputPath(`provider-error-${theme}.png`),
      scale: 'css',
    })
    await failure.getByText('Error details', { exact: true }).click()
    await expect(failure.locator('pre')).toHaveText(raw)
    expect(
      await rows.evaluateAll((items) =>
        items.every((item) => item.scrollWidth <= item.clientWidth),
      ),
    ).toBe(true)
    await failure.scrollIntoViewIfNeeded()
    await accounts.screenshot({
      path: info.outputPath(`provider-error-${theme}-details.png`),
      scale: 'css',
    })
    await failure.getByText('Error details', { exact: true }).click()
    await settings
      .getByRole('button', { name: /^Back to (workspace|chat|Project)$/, exact: true })
      .click()
  }
  expect(errors).toEqual([])
})
