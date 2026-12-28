import { expect } from '@playwright/test'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '../support/feedback-test'
import { feedbackState, updateFeedback } from '../support/feedback'
import { openSettings, setAppearance, setReducedTransparency } from '../support/settings'
import { colorChannels, contrastRatio } from '../support/color-contrast'
import { initialModelConnections, type ModelConnection } from '../../src/shared/model-connections'

function state() {
  const snapshot = feedbackState()
  snapshot.modelConnections = initialModelConnections()
  snapshot.connection = { status: 'disconnected', authenticated: false, error: null, models: [] }
  return snapshot
}

test.describe('first-run Providers', () => {
  test.use({ electronEnv: { CODEX_HOME: ' ', OPENAI_API_KEY: 'external-fixture-key' } })

  test('checks only the cohort profile, and only on explicit request', async ({
    application,
    directory,
  }, info) => {
    const page = await application.firstWindow()
    await setAppearance(page, 'light')
    const settings = await openSettings(page, 'global', 'providers')
    const accounts = settings.getByRole('region', { name: 'Built-in accounts', exact: true })
    const rows = accounts.getByRole('listitem')
    await expect(rows.getByRole('status')).toHaveText(
      initialModelConnections().map(() => 'Not connected'),
    )
    await expect(accounts.getByRole('alert')).toHaveCount(0)
    await expect(accounts.getByRole('button', { name: 'Sign in to Codex' })).toBeEnabled()
    await accounts.screenshot({ path: info.outputPath('providers-first-open.png'), scale: 'css' })
    const profile = join(directory, 'data', 'model-accounts', 'codex')
    await expect(access(profile)).rejects.toMatchObject({ code: 'ENOENT' })

    await page.evaluate(() => window.cohort.listProviderModels({ type: 'codex' }))
    const codex = rows.filter({ hasText: 'Codex' })
    await expect(codex.getByRole('status')).toHaveText('Not connected')
    await expect(codex.getByRole('alert')).toHaveCount(0)
    await expect(access(profile)).resolves.toBeUndefined()
  })
})

test('connection indicators use actual green and gray in both themes', async ({
  openFeedback,
}, info) => {
  const snapshot = state()
  const page = await openFeedback(snapshot)
  await setReducedTransparency(page, true)
  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    const settings = await openSettings(page, 'global', 'providers')
    const accounts = settings.getByRole('region', { name: 'Built-in accounts', exact: true })
    const codexRow = accounts.getByRole('listitem').filter({ hasText: 'Codex' })
    const dot = codexRow.locator('.model-connection-dot')
    const expected = theme === 'light' ? 'rgb(22, 131, 61)' : 'rgb(53, 184, 101)'
    const current = await page.evaluate(() => window.cohort.bootstrap())
    for (const status of ['disconnected', 'connecting', 'error', 'ready'] as const) {
      current.modelConnections = initialModelConnections().map((entry) => ({
        ...entry,
        status,
        authenticated: false,
      }))
      await page.evaluate(
        (snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot),
        current,
      )
      await expect(dot).toHaveCSS('background-color', 'rgb(133, 133, 133)')
    }
    current.modelConnections = initialModelConnections().map((entry) => ({
      ...entry,
      status: 'error',
      authenticated: true,
    }))
    await page.evaluate((snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot), current)
    await expect(dot).toHaveCSS('background-color', 'rgb(133, 133, 133)')
    const disconnectedColors = await dot.evaluate((element) => ({
      dot: getComputedStyle(element).backgroundColor,
      surface: getComputedStyle(element.closest('.settings-page')!).backgroundColor,
    }))
    expect(
      contrastRatio(
        colorChannels(disconnectedColors.dot),
        colorChannels(disconnectedColors.surface),
      ),
    ).toBeGreaterThanOrEqual(3)
    current.modelConnections = initialModelConnections().map((entry) =>
      entry.provider === 'copilot' || entry.provider === 'codex'
        ? { ...entry, status: 'ready', authenticated: true }
        : entry,
    )
    current.connection = { status: 'ready', authenticated: true, error: null, models: [] }
    await page.evaluate((snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot), current)
    await expect(dot).toHaveCSS('background-color', expected)
    const colors = await dot.evaluate((element) => ({
      dot: getComputedStyle(element).backgroundColor,
      surface: getComputedStyle(element.closest('.settings-page')!).backgroundColor,
    }))
    expect(
      contrastRatio(colorChannels(colors.dot), colorChannels(colors.surface)),
    ).toBeGreaterThanOrEqual(3)
    await accounts.screenshot({ path: info.outputPath(`model-indicators-${theme}.png`) })
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  }
})

test('isolated accounts support confirmed sign-out, retain profiles, and allow signing in again', async ({
  openFeedback,
}, info) => {
  const snapshot = state()
  snapshot.modelConnections = initialModelConnections().map((entry) => ({
    ...entry,
    status: 'ready',
    authenticated: true,
  }))
  snapshot.connection = { status: 'ready', authenticated: true, error: null, models: [] }
  snapshot.providers = [
    {
      id: 'custom-codex',
      name: 'Saved custom Codex',
      provider: { type: 'openai', wireApi: 'responses', baseUrl: 'https://models.invalid/v1' },
      environmentNames: [],
    },
  ]
  const page = await openFeedback(snapshot)
  await setAppearance(page, 'light')
  await openSettings(page, 'global', 'providers')
  const accounts = page.locator('.model-connections')
  const sources = initialModelConnections().filter(({ provider }) => provider !== 'copilot')
  for (const [index, source] of sources.entries()) {
    const signOut = accounts.getByRole('button', {
      name: `Sign out of ${source.name}`,
      exact: true,
    })
    await expect(signOut).toBeEnabled()
    await signOut.click()
    const dialog = page.getByRole('dialog', { name: `Sign out of ${source.name}?`, exact: true })
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await expect(dialog).toHaveAccessibleDescription(
      source.provider === 'cursor'
        ? 'This removes the key from cohort. To revoke it, open API Keys in your Cursor dashboard.'
        : 'This signs you out of cohort only. Your CLI and browser sessions stay signed in.',
    )
    await expect(dialog).toHaveAttribute('closedby', 'closerequest')
    await expect(dialog).toHaveCSS('overscroll-behavior', 'contain')
    if (index === 0) {
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(signOut).toBeFocused()
      await signOut.click()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(signOut).toBeFocused()
      expect(
        await page.evaluate(() =>
          Reflect.get(window.cohort, 'commands')().filter(
            (entry: { type: string }) => entry.type === 'model-logout',
          ),
        ),
      ).toEqual([])
      await signOut.click()
    }
    if (index === 0)
      await page.screenshot({ path: info.outputPath('01-cohort-sign-out-confirmation.png') })
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(
      accounts.getByRole('button', { name: `Sign in to ${source.name}`, exact: true }),
    ).toBeEnabled()
    const remaining = sources.length - index // Copilot stays connected.
    await expect(accounts.getByRole('status').filter({ hasText: /^Connected$/ })).toHaveCount(
      remaining,
    )
  }
  await page.screenshot({ path: info.outputPath('02-cohort-accounts-signed-out.png') })
  const signedOut = await page.evaluate(() => window.cohort.bootstrap())
  expect(signedOut.providers).toEqual(snapshot.providers)
  expect(signedOut.projects[0]!.team).toEqual(snapshot.projects[0]!.team)
  expect(signedOut.discussions).toEqual(snapshot.discussions)
  expect(
    await page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().filter(
        (entry: { type: string }) => entry.type === 'model-logout',
      ),
    ),
  ).toEqual(sources.map((source) => ({ type: 'model-logout', provider: source.provider })))
  await accounts.getByRole('button', { name: 'Sign in to Codex', exact: true }).click()
  await expect(
    accounts.getByRole('button', { name: 'Cancel Codex sign-in', exact: true }),
  ).toBeEnabled()
  const completed = await page.evaluate(() => window.cohort.bootstrap())
  completed.modelConnections = completed.modelConnections!.map((source) =>
    source.provider === 'codex'
      ? { ...source, status: 'ready', authenticated: true, signingIn: false, login: null }
      : source,
  )
  await page.evaluate((snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot), completed)
  await expect(
    accounts.getByRole('button', { name: 'Sign out of Codex', exact: true }),
  ).toBeEnabled()
  await expect(accounts.getByRole('status').filter({ hasText: /^Connected$/ })).toHaveCount(2)
  await page.reload()
  await openSettings(page, 'global', 'providers')
  await expect(
    accounts.getByRole('button', { name: 'Sign out of Codex', exact: true }),
  ).toBeEnabled()
  await expect(
    accounts.getByRole('button', { name: 'Disconnect GitHub Copilot', exact: true }),
  ).toBeEnabled()
})

for (const theme of ['light', 'dark'] as const) {
  test(`Copilot uses Connect before and after disconnecting from cohort (${theme})`, async ({
    openFeedback,
  }, info) => {
    const page = await openFeedback(state())
    if (theme === 'dark') await page.setViewportSize({ width: 760, height: 620 })
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const settings = await openSettings(page, 'global', 'providers')
    const accounts = settings.getByRole('region', { name: 'Built-in accounts', exact: true })
    const row = accounts.getByRole('listitem').filter({ hasText: 'GitHub Copilot' })
    const connect = row.getByRole('button', { name: 'Connect GitHub Copilot', exact: true })
    const disconnect = row.getByRole('button', {
      name: 'Disconnect GitHub Copilot',
      exact: true,
    })
    const status = row.getByRole('status')
    const updateConnection = async (
      result: Pick<ModelConnection, 'status' | 'authenticated' | 'error'>,
    ) => {
      const current = await page.evaluate(() => window.cohort.bootstrap())
      current.connection = { ...current.connection, ...result }
      current.modelConnections = current.modelConnections!.map((entry) =>
        entry.provider === 'copilot' ? { ...entry, ...result, signingIn: false } : entry,
      )
      await page.evaluate(
        (snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot),
        current,
      )
    }
    const ready = { status: 'ready', authenticated: true, error: null } as const
    const capture = (name: string) => accounts.screenshot({ path: info.outputPath(`${name}.png`) })

    await expect(row.getByText('Uses your existing CLI login')).toBeVisible()
    await expect(status).toHaveText('Not connected')
    await expect(connect).toHaveText('Connect')
    await capture('01-copilot-not-connected')
    await connect.press('Enter')
    await expect(status).toHaveText('Connecting...')
    await expect(connect).toBeDisabled()
    await capture('02-copilot-connecting')
    await updateConnection({
      status: 'error',
      authenticated: false,
      error: 'Sign in with the GitHub Copilot CLI or gh.',
    })
    await expect(row.getByRole('alert')).toHaveText('Sign in with the GitHub Copilot CLI or gh.')
    await expect(connect).toBeEnabled()
    await capture('03-copilot-cli-login-required')
    await connect.click()
    await updateConnection(ready)
    await expect(status).toHaveText('Connected')
    await expect(disconnect).toHaveText('Disconnect')
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await capture('04-copilot-connected')

    await page.evaluate(() => Reflect.get(window.cohort, 'setAccountLogoutBlocked')(true))
    if (theme === 'light') await disconnect.click()
    else await disconnect.press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(status).toHaveText('Disconnecting...')
    await expect(disconnect).toBeDisabled()
    await capture('05-copilot-disconnecting')
    await page.evaluate(() => Reflect.get(window.cohort, 'setAccountLogoutBlocked')(false))
    await expect(status).toHaveText('Not connected')
    await expect(row.getByRole('alert')).toHaveCount(0)
    await capture('06-copilot-disconnected')

    await accounts.getByRole('button', { name: 'Check accounts', exact: true }).click()
    await expect(status).toHaveText('Not connected')
    await expect(connect).toHaveText('Connect')
    await connect.click()
    await updateConnection(ready)
    await expect(status).toHaveText('Connected')
    await capture('07-copilot-connected-again')
    const commands = await page.evaluate(() => Reflect.get(window.cohort, 'commands')())
    expect(commands.filter((entry: { provider?: string }) => entry.provider === 'copilot')).toEqual(
      [
        { type: 'model-login', provider: 'copilot' },
        { type: 'model-login', provider: 'copilot' },
        { type: 'model-logout', provider: 'copilot' },
        { type: 'model-login', provider: 'copilot' },
      ],
    )
  })
}

test('sign-out shares the busy gate, exposes failures with focus, and can be retried without losing login', async ({
  openFeedback,
}) => {
  const snapshot = state()
  snapshot.modelConnections = initialModelConnections().map((entry) => ({
    ...entry,
    status: 'ready',
    authenticated: true,
  }))
  const connectedCount = snapshot.modelConnections.length
  const page = await openFeedback(snapshot)
  await openSettings(page, 'global', 'providers')
  const accounts = page.locator('.model-connections')
  const signOut = accounts.getByRole('button', { name: 'Sign out of Codex', exact: true })
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountLogoutBlocked')(true))
  await signOut.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(accounts.getByText('Signing out...', { exact: true })).toBeVisible()
  await expect(signOut).toBeDisabled()
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeDisabled()
  await expect(
    accounts.getByRole('button', { name: 'Sign out of Claude Code', exact: true }),
  ).toBeDisabled()
  await expect(
    page.getByRole('button', { name: 'New custom connection', exact: true }),
  ).toBeDisabled()
  await page.evaluate(() => {
    Reflect.get(window.cohort, 'setAccountLogoutError')('Fixture native sign-out failed')
    Reflect.get(window.cohort, 'setAccountLogoutBlocked')(false)
  })
  const error = page.getByRole('alert').filter({ hasText: 'Fixture native sign-out failed' })
  await expect(error).toBeVisible()
  await expect(error).toBeFocused()
  await expect(signOut).toBeEnabled()
  await expect(accounts.getByRole('status').filter({ hasText: /^Connected$/ })).toHaveCount(
    connectedCount,
  )
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountLogoutError')(null))
  await signOut.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(
    accounts.getByRole('button', { name: 'Sign in to Codex', exact: true }),
  ).toBeEnabled()
  await expect(accounts.getByRole('status').filter({ hasText: /^Connected$/ })).toHaveCount(
    connectedCount - 1,
  )
  expect(
    await page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().filter(
        (entry: { type: string }) => entry.type === 'model-logout',
      ),
    ),
  ).toHaveLength(2)
})

test('the real desktop bridge validates sign-out targets and safely handles an isolated already-logged-out Codex account', async ({
  application,
}) => {
  const actual = await application.firstWindow()
  const before = await actual.evaluate(() => window.cohort.checkModelConnections())
  expect(before.modelConnections?.find((entry) => entry.provider === 'codex')).toMatchObject({
    authenticated: false,
  })
  await expect(
    actual.evaluate(() =>
      Reflect.apply(Reflect.get(window.cohort, 'signOutModel'), window.cohort, ['cc-switch']),
    ),
  ).rejects.toThrow()
  const after = await actual.evaluate(() => window.cohort.signOutModel('codex'))
  expect(after.modelConnections?.find((entry) => entry.provider === 'codex')).toMatchObject({
    status: 'disconnected',
    authenticated: false,
  })
  expect(after.providers).toEqual(before.providers)
  expect(after.projects).toEqual(before.projects)
})

test('built-in accounts have roomier rows with status in the middle at wide and narrow widths', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(state())
  const names = ['Codex', 'Claude Code', 'Google Gemini', 'GitHub Copilot', 'Cursor (Preview)']

  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize(
      theme === 'light' ? { width: 1280, height: 760 } : { width: 760, height: 620 },
    )
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const settings = await openSettings(page, 'global', 'providers')
    const accounts = settings.getByRole('region', { name: 'Built-in accounts', exact: true })
    const rows = accounts.getByRole('listitem')
    await expect(rows.locator('.provider-row-identity strong')).toHaveText(names)
    await expect(accounts.getByText('Google AI via Antigravity CLI', { exact: true })).toHaveCount(
      0,
    )
    const minSideInset = theme === 'light' ? 18 : 13
    let statusColumn: number | undefined
    let firstRowHeight: number | undefined
    for (const [index, name] of names.entries()) {
      const row = rows.nth(index)
      const logo = row.locator('.provider-logo')
      await expect(logo).toBeVisible()
      const copilot = name === 'GitHub Copilot'
      const action = row.getByRole('button', {
        name: copilot ? `Connect ${name}` : `Sign in to ${name}`,
        exact: true,
      })
      const status = row.getByRole('status')
      await expect(action).toBeInViewport()
      await expect(status).toHaveText('Not connected')
      const [logoBox, identityBox, statusBox, buttonBox, rowBox] = await Promise.all([
        logo.boundingBox(),
        row.locator('.provider-row-identity').boundingBox(),
        status.boundingBox(),
        action.boundingBox(),
        row.locator('.provider-row').boundingBox(),
      ])
      const leftInset = logoBox!.x - rowBox!.x
      const rightInset = rowBox!.x + rowBox!.width - buttonBox!.x - buttonBox!.width
      expect(leftInset).toBeGreaterThanOrEqual(minSideInset)
      expect(rightInset).toBeCloseTo(leftInset, 0)
      expect(statusBox!.x).toBeGreaterThan(identityBox!.x + identityBox!.width)
      expect(buttonBox!.x).toBeGreaterThanOrEqual(statusBox!.x + statusBox!.width)
      expect(statusBox!.y + statusBox!.height / 2).toBeCloseTo(
        identityBox!.y + identityBox!.height / 2,
        0,
      )
      statusColumn ??= statusBox!.x
      firstRowHeight ??= rowBox!.height
      expect(statusBox!.x).toBeCloseTo(statusColumn, 0)
      if (copilot) expect(rowBox!.height).toBeGreaterThanOrEqual(firstRowHeight)
      else expect(rowBox!.height).toBeCloseTo(Math.max(firstRowHeight, identityBox!.height + 24), 0)
      expect(buttonBox!.y - rowBox!.y).toBeGreaterThanOrEqual(10)
      expect(rowBox!.y + rowBox!.height - buttonBox!.y - buttonBox!.height).toBeGreaterThanOrEqual(
        10,
      )
    }
    await expect(accounts.getByRole('img')).toHaveCount(0)
    const sources = await rows.locator('.provider-logo').evaluateAll((logos) =>
      Promise.all(
        logos.map(async (logo) => {
          const source =
            logo instanceof HTMLImageElement
              ? logo.src
              : /^url\("(.*)"\)$/.exec(getComputedStyle(logo).maskImage)?.[1]
          if (!source) throw new Error('Account logo has no image source')
          const image = new Image()
          image.src = source
          await image.decode()
          return source
        }),
      ),
    )
    expect(sources.every((source) => /^(file:|data:image\/)/.test(source))).toBe(true)
    expect(new Set(sources).size).toBe(names.length)
    expect(
      await rows.evaluateAll((items) =>
        items.every((item) => item.scrollWidth <= item.clientWidth),
      ),
    ).toBe(true)
    await page.screenshot({ path: info.outputPath(`built-in-accounts-${theme}.png`), scale: 'css' })
  }
})

test('Providers opens before any project and sign-in flows remain source-specific', async ({
  openFeedback,
}) => {
  const snapshot = state()
  snapshot.activeProjectId = null
  snapshot.projects = []
  snapshot.discussions = []
  const page = await openFeedback(snapshot)
  const settingsButton = page
    .locator('.sidebar-footer')
    .getByRole('button', { name: 'Settings', exact: true })
  await settingsButton.click()
  const settings = page.locator('.settings-page')
  await expect(settings.getByRole('tab', { name: 'Global', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await settings.getByRole('tab', { name: 'Providers', exact: true }).click()
  await expect(settings.getByRole('tab', { name: 'Providers', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const accounts = settings.locator('.model-connections')
  await expect(
    accounts.getByRole('button', { name: 'Connect GitHub Copilot', exact: true }),
  ).toBeEnabled()
  for (const name of ['Codex', 'Claude Code', 'Google Gemini', 'Cursor (Preview)'])
    await expect(
      accounts.getByRole('button', { name: `Sign in to ${name}`, exact: true }),
    ).toBeEnabled()
  await accounts.getByRole('button', { name: 'Sign in to Codex', exact: true }).click()
  await accounts.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).click()
  await expect(
    accounts.getByRole('button', { name: 'Cancel Codex sign-in', exact: true }),
  ).toBeEnabled()
  await expect(
    accounts.getByRole('button', { name: 'Cancel Claude Code sign-in', exact: true }),
  ).toBeEnabled()
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeEnabled()
  await accounts.getByRole('button', { name: 'Check accounts', exact: true }).click()
  await expect(
    accounts.getByRole('button', { name: 'Cancel Codex sign-in', exact: true }),
  ).toBeEnabled()
  await accounts.getByRole('button', { name: 'Cancel Codex sign-in', exact: true }).click()
  await expect(
    accounts.getByRole('button', { name: 'Sign in to Codex', exact: true }),
  ).toBeEnabled()
  await expect(
    accounts.getByRole('button', { name: 'Cancel Claude Code sign-in', exact: true }),
  ).toBeEnabled()
  await accounts.getByRole('button', { name: 'Cancel Claude Code sign-in', exact: true }).click()
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(settingsButton).toBeFocused()
})

test('native sign-in hints are usable and disappear after cancelling the selected source', async ({
  openFeedback,
}, info) => {
  const page = await openFeedback(state())
  await page.setViewportSize({ width: 760, height: 620 })
  await setAppearance(page, 'dark')
  await openSettings(page, 'global', 'providers')
  const accounts = page.locator('.model-connections')
  await accounts.getByRole('button', { name: 'Sign in to Codex', exact: true }).click()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const connection = snapshot.modelConnections?.find((entry) => entry.provider === 'codex')
  expect(connection).toBeDefined()
  connection!.login = { url: 'https://auth.openai.com/activate', userCode: 'FIXTURE-CODE' }
  await page.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), snapshot)
  const row = accounts.getByRole('listitem').filter({ hasText: 'Codex' })
  const cancel = row.getByRole('button', { name: 'Cancel Codex sign-in', exact: true })
  const copy = row.getByRole('button', { name: 'Copy Codex sign-in code', exact: true })
  await expect(row.getByRole('status')).toHaveText('Waiting for browser sign-in')
  await expect(copy).toBeInViewport()
  const [cancelBox, copyBox] = await Promise.all([cancel.boundingBox(), copy.boundingBox()])
  expect(copyBox!.y).toBeGreaterThan(cancelBox!.y + cancelBox!.height)
  expect(await row.evaluate((item) => item.scrollWidth <= item.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('built-in-accounts-sign-in.png'), scale: 'css' })
  await cancel.focus()
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await copy.press('Enter')
  await accounts.getByRole('button', { name: 'Open sign-in page', exact: true }).click()
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual(
    expect.arrayContaining([
      { type: 'copy', text: 'FIXTURE-CODE' },
      { type: 'open-url', url: 'https://auth.openai.com/activate' },
    ]),
  )
  await cancel.click()
  await expect(accounts.getByText('FIXTURE-CODE', { exact: true })).toHaveCount(0)
  await expect(
    accounts.getByRole('button', { name: 'Open sign-in page', exact: true }),
  ).toHaveCount(0)
})

test('composer Provider action follows account status and restores focus after setup', async ({
  openFeedback,
  application,
}, info) => {
  const page = await openFeedback(state())
  const native = await application.browserWindow(page)
  for (const [theme, width] of [
    ['light', 900],
    ['dark', 1280],
  ] as const) {
    await native.evaluate((window, width) => window.setContentSize(width, 760), width)
    await setAppearance(page, theme)
    const capture = (step: string) =>
      page.screenshot({ path: info.outputPath(`${theme}-${step}.png`), scale: 'css' })
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill('Keep this draft until I connect.')
    await capture('0-draft')
    if (theme === 'light') await message.press('Enter')
    else await page.getByRole('button', { name: 'Send message', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Agent settings' })
    const connect = panel.getByRole('button', {
      name: 'Connect to load models',
      exact: true,
    })
    await expect(connect).toBeFocused()
    await expect(message).toHaveValue('Keep this draft until I connect.')
    const model = panel.getByRole('combobox', { name: 'Model', exact: true })
    await expect(model).toBeDisabled()
    await expect(model.locator('option:checked')).toHaveText('Choose a model')
    await expect(connect).toHaveAccessibleDescription('GitHub Copilot')
    const provider = panel.getByRole('combobox', { name: 'Provider', exact: true })
    const bounds = await provider.boundingBox()
    expect((await connect.boundingBox())!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height)
    await expect(connect).toHaveCSS('text-decoration-line', 'underline')
    const heading = panel.locator('.field-label-row').filter({ hasText: 'Provider' })
    await expect(heading.locator('.provider-status-dot')).toHaveCount(0)
    await capture('1-connect')
    if (theme === 'light') await connect.click({ position: { x: 8, y: 12 } })
    else await connect.press('Enter')
    await expect(page.locator('.providers-settings')).toBeVisible()
    await capture('2-providers')
    await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(connect).toBeFocused()
    await capture('3-return')
    const snapshot = await page.evaluate(() => window.cohort.bootstrap())
    const account = snapshot.modelConnections!.find((entry) => entry.id === 'copilot')!
    const updateAccount = async (changes: Partial<ModelConnection>) => {
      Object.assign(account, changes)
      await updateFeedback(page, snapshot)
    }
    await updateAccount({ signingIn: true })
    await expect(panel.getByText('Connecting…', { exact: true })).toBeVisible()
    await expect(connect).toHaveCount(0)
    await capture('4-connecting')
    await updateAccount({
      signingIn: false,
      status: 'error',
      error: 'Sign-in expired. Please sign in again.',
    })
    await expect(connect).toBeVisible()
    await expect(panel.getByRole('alert')).toHaveText('Sign-in expired. Please sign in again.')
    await capture('5-failed')
    await updateAccount({
      status: 'ready',
      authenticated: true,
      error: null,
      models: [{ id: 'sample', name: 'Sample model' }],
    })
    await expect(connect).toHaveCount(0)
    await expect(heading).toHaveText('Provider')
    await expect(heading.locator('.provider-status-dot')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Manage providers', exact: true })).toBeVisible()
    await expect(model).toBeEnabled()
    await expect(model.locator('option[value="sample"]')).toHaveText('Sample model')
    await expect(message).toHaveValue('Keep this draft until I connect.')
    await capture('6-connected')
    await updateAccount({ modelsError: 'Catalogue unavailable.' })
    await expect(panel.getByRole('button', { name: 'Retry models' })).toBeVisible()
    await expect(heading).toHaveText('Provider')
    await updateAccount({
      status: 'disconnected',
      authenticated: false,
      models: [],
      modelsError: null,
    })
    await expect(connect).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
  }
  await native.dispose()
})

test('native account checks leave Provider drafts usable while writes retain the busy gate', async ({
  openFeedback,
}) => {
  const page = await openFeedback(state())
  await openSettings(page, 'global', 'providers')
  const accounts = page.locator('.model-connections')
  const editor = page.locator('.providers-settings')
  await editor.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await editor
    .getByRole('textbox', { name: 'Connection name (required)', exact: true })
    .fill('Busy native profile')
  await editor.getByRole('combobox', { name: 'Harness', exact: true }).selectOption('copilot')
  await editor.getByRole('button', { name: 'Ollama / OpenAI Chat', exact: true }).click()
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckBlocked')(true))
  await accounts.getByRole('button', { name: 'Check accounts', exact: true }).click()
  await expect(editor.getByRole('button', { name: 'Save connection', exact: true })).toBeEnabled()
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeDisabled()
  await expect(
    accounts.getByRole('button', { name: 'Sign in to Claude Code', exact: true }),
  ).toBeDisabled()
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckBlocked')(false))
  await expect(editor.getByRole('button', { name: 'Save connection', exact: true })).toBeEnabled()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await editor.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeDisabled()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeEnabled()
  await editor.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await page.evaluate(() =>
    Reflect.get(window.cohort, 'setAccountCheckError')('Synthetic account service failure'),
  )
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckBlocked')(true))
  await accounts.getByRole('button', { name: 'Check accounts', exact: true }).click()
  const name = editor.getByRole('textbox', { name: 'Connection name (required)', exact: true })
  await name.fill('Retained Provider draft')
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckBlocked')(false))
  await expect(accounts.getByRole('alert')).toHaveText('Synthetic account service failure')
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('Retained Provider draft')
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckError')(null))
  await accounts.getByRole('button', { name: 'Check accounts', exact: true }).click()
  await expect(accounts.getByRole('alert')).toHaveCount(0)
  await expect(accounts.getByRole('button', { name: 'Check accounts', exact: true })).toBeEnabled()
  await expect(name).toHaveValue('Retained Provider draft')
})

test('multiple account statuses remain usable at minimum size and in forced colors', async ({
  application,
  openFeedback,
}, info) => {
  const snapshot = state()
  snapshot.modelConnections = snapshot.modelConnections!.map(
    (entry): ModelConnection => ({
      ...entry,
      status: entry.provider === 'claude-code' ? 'error' : 'ready',
      authenticated: entry.provider !== 'claude-code',
      error: entry.provider === 'claude-code' ? 'Check the native Claude Code sign-in.' : null,
    }),
  )
  const page = await openFeedback(snapshot)
  const window = await application.browserWindow(page)
  await window.evaluate((window) => window.setSize(900, 620))
  await openSettings(page, 'global', 'providers')
  const accounts = page.locator('.model-connections')
  await expect(accounts.getByRole('status').filter({ hasText: 'Connected' })).toHaveCount(4)
  await expect(accounts.getByRole('alert')).toHaveText('Check the native Claude Code sign-in.')
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBe(0)
  const widths = await accounts
    .locator('.model-account')
    .evaluateAll((elements) =>
      elements.map((element) => ({ width: element.clientWidth, content: element.scrollWidth })),
    )
  for (const width of widths) expect(width.content).toBeLessThanOrEqual(width.width)
  await page.screenshot({ path: info.outputPath('model-connections-minimum.png') })
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(accounts.getByRole('status').filter({ hasText: 'Connected' })).toHaveCount(4)
  await expect(accounts.locator('.model-connection-dot').first()).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  )
  await page.screenshot({ path: info.outputPath('model-connections-forced-colors.png') })
})
