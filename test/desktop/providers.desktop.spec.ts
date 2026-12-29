import { expect } from '@playwright/test'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { parse } from 'yaml'
import { test } from '../support/feedback-test'
import { openAgentSettings, openSettings, setAppearance } from '../support/settings'
import { anthropicServer } from '../support/anthropic-server'
import { codexResponse, codexServer } from '../support/codex-server'

test('named connections coexist with native sign-in and keep values write-only across reloads', async ({
  application,
  directory,
}, info) => {
  const page = await application.firstWindow()
  await openSettings(page, 'global', 'providers')
  const providers = page.locator('.providers-settings')
  const newConnection = providers.getByRole('button', {
    name: 'New custom connection',
    exact: true,
  })
  await expect(providers.getByRole('heading', { name: 'Built-in accounts' })).toBeVisible()
  await expect(
    providers.getByRole('button', { name: 'Sign in to Claude Code', exact: true }),
  ).toBeVisible()
  await newConnection.click()
  const edit = providers.getByRole('region', { name: 'New custom connection', exact: true })
  const name = edit.getByRole('textbox', { name: 'Connection name (required)' })
  const feedback = edit.getByRole('status')
  await expect(name).toBeFocused()
  await expect(feedback).toBeEmpty()
  await expect(feedback).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  expect(
    await feedback.evaluate((element) => element.getBoundingClientRect().height),
  ).toBeLessThanOrEqual(1)
  await edit.screenshot({ path: info.outputPath('provider-new-connection.png'), scale: 'css' })
  await edit.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(feedback).toHaveText('Enter a valid connection name.')
  await expect(feedback).toBeFocused()
  await name.fill('Claude - Company gateway')
  await expect(feedback).toBeEmpty()
  await expect(feedback).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await edit
    .getByRole('textbox', { name: 'Endpoint (required)' })
    .fill('https://models.example.invalid')
  const key = 'synthetic-desktop-provider-key'
  const value = 'synthetic-private-feature-value'
  const variableNames = edit.getByRole('textbox', { name: 'Variable name' })
  const values = edit.getByLabel('Secret value', { exact: true })
  await expect(variableNames).toHaveValue('ANTHROPIC_API_KEY')
  await expect(edit.getByRole('button', { name: 'ANTHROPIC_API_KEY', exact: true })).toBeDisabled()
  await edit.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(feedback).toHaveText(
    'Enter an API key or a Bearer token under Environment variables to save this connection.',
  )
  await edit.screenshot({ path: info.outputPath('provider-missing.png'), scale: 'css' })
  await values.fill('synthetic-old-key')
  await edit.getByRole('button', { name: 'ANTHROPIC_AUTH_TOKEN', exact: true }).click()
  await values.last().fill(key)
  await edit.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(feedback).toHaveText(
    'You entered both an API key and a Bearer token. Clear the one you don’t want to use.',
  )
  await edit.screenshot({ path: info.outputPath('provider-conflict.png'), scale: 'css' })
  await edit.getByRole('button', { name: 'Remove ANTHROPIC_API_KEY' }).click()
  await expect(feedback).toBeEmpty()
  await expect(values).toHaveValue(key)
  await edit.screenshot({ path: info.outputPath('provider-token.png'), scale: 'css' })
  await edit.getByRole('button', { name: 'Add variable' }).click()
  await variableNames.last().fill('PROVIDER_FEATURE')
  await values.last().fill(value)
  await expect(values.first()).toHaveAttribute('type', 'password')
  await edit.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(providers.getByText('Claude - Company gateway', { exact: true })).toBeVisible()
  await expect(newConnection).toBeFocused()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.projects).toEqual([])
  expect(snapshot.providers).toEqual([
    expect.objectContaining({
      name: 'Claude - Company gateway',
      environmentNames: ['ANTHROPIC_AUTH_TOKEN', 'PROVIDER_FEATURE'],
      provider: {
        type: 'anthropic',
        authType: 'bearer',
        baseUrl: 'https://models.example.invalid',
      },
    }),
  ])
  const registry = await readFile(
    join(directory, 'data', 'providers', 'provider-environments.json'),
    'utf8',
  )
  const settings = await readFile(join(directory, 'data', 'settings.yaml'), 'utf8')
  expect(parse(settings).providers[0].name).toBe('Claude - Company gateway')
  expect(JSON.stringify(snapshot) + registry + settings).not.toContain(key)
  expect(JSON.stringify(snapshot) + registry + settings).not.toContain(value)
  await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
  await page.reload()
  await openSettings(page, 'global', 'providers')
  await providers.getByRole('button', { name: 'Edit Claude - Company gateway' }).click()
  const editor = providers.getByRole('region', { name: 'Edit connection' })
  await expect(editor.getByRole('textbox', { name: 'Endpoint (required)' })).toBeDisabled()
  await expect(editor.getByLabel('Secret value', { exact: true }).first()).toHaveValue('')
  await expect(editor.getByLabel('Secret value', { exact: true }).last()).toHaveValue('')
  await editor.getByRole('textbox', { name: 'Connection name (required)' }).fill('Claude - Work')
  await editor.getByRole('button', { name: 'Remove PROVIDER_FEATURE' }).click()
  await editor.screenshot({
    path: info.outputPath('providers-connection-editor.png'),
    scale: 'css',
  })
  await editor.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(providers.getByText('Claude - Work', { exact: true })).toBeVisible()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).providers?.[0]?.environmentNames,
    )
    .toEqual(['ANTHROPIC_AUTH_TOKEN'])
  const input = await page.context().newCDPSession(page)
  const row = providers.getByRole('region', { name: 'Custom connections' }).locator('.provider-row')
  for (const [theme, width, touch] of [
    ['dark', 900, true],
    ['dark', 820, true],
    ['light', 1180, false],
  ] as const) {
    await setAppearance(page, theme)
    await page.setViewportSize({ width, height: 720 })
    await input.send('Emulation.setTouchEmulationEnabled', { enabled: touch })
    await expect
      .poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches))
      .toBe(touch)
    await openSettings(page, 'global', 'providers')
    await row.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: info.outputPath(`custom-connections-${theme}-${width}.png`),
      scale: 'css',
    })
    const buttons = await row.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return Array.from(element.querySelectorAll('.provider-row-actions button'), (button) => {
        const { top, width, height, left, right } = button.getBoundingClientRect()
        return {
          top: Math.round(top),
          target: Math.min(width, height),
          fits: left >= bounds.left && right <= Math.min(bounds.right, window.innerWidth),
        }
      })
    })
    expect(buttons).toHaveLength(3)
    expect(new Set(buttons.map(({ top }) => top)).size).toBe(1)
    for (const button of buttons) {
      expect(button.fits).toBe(true)
      expect(button.target).toBeGreaterThanOrEqual(touch ? 44 : 24)
    }
  }
  await input.detach()
  await providers.getByRole('button', { name: 'Remove Claude - Work' }).click()
  await providers.getByRole('button', { name: 'Remove connection', exact: true }).click()
  await expect(providers.getByText('No custom connections yet.')).toBeVisible()
})

test('a pasted Anthropic token saves and Check uses it to load the model catalogue', async ({
  application,
}) => {
  const token = 'synthetic-gateway-token'
  const probes: { url?: string; bearer?: string; apiKey?: string | string[] }[] = []
  const server = createServer((request, response) => {
    const bearer = request.headers.authorization
    const apiKey = request.headers['x-api-key']
    probes.push({ url: request.url, bearer, apiKey })
    const authorized = request.method === 'GET' && bearer === `Bearer ${token}` && !apiKey
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ id: 'gateway-model', display_name: 'Gateway model' }] }))
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP fixture address.')
    const page = await application.firstWindow()
    const settings = await openSettings(page, 'global', 'providers')
    await settings.getByRole('button', { name: 'New custom connection', exact: true }).click()
    const form = settings.getByRole('region', { name: 'New custom connection', exact: true })
    await form.getByRole('textbox', { name: 'Connection name (required)' }).fill('Claude gateway')
    await form
      .getByRole('textbox', { name: 'Endpoint (required)' })
      .fill(`http://127.0.0.1:${address.port}`)
    await form.getByRole('button', { name: 'Add variable' }).click()
    await form.getByRole('textbox', { name: 'Variable name' }).last().fill('ANTHROPIC_AUTH_TOKEN')
    await form.getByLabel('Secret value', { exact: true }).last().fill(token)
    await form.getByRole('button', { name: 'Save connection', exact: true }).click()
    const row = settings
      .getByRole('region', { name: 'Custom connections' })
      .locator('.provider-row')
    await expect(row, 'The Anthropic token-only connection should save.').toBeVisible()
    await expect(row.getByRole('status')).toHaveText('Not checked')
    expect(probes).toEqual([])
    await row.getByRole('button', { name: 'Check Claude gateway' }).click()
    await expect(row.getByRole('status')).toHaveText('Connected')
    expect(probes).toEqual([
      { url: '/v1/models?limit=100', bearer: `Bearer ${token}`, apiKey: undefined },
    ])
    const snapshot = await page.evaluate(() => window.cohort.bootstrap())
    expect(snapshot.providers?.[0]).toMatchObject({
      provider: { type: 'anthropic', authType: 'bearer' },
      environmentNames: ['ANTHROPIC_AUTH_TOKEN'],
    })
    expect(JSON.stringify(snapshot)).not.toContain(token)
  } finally {
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`a compatible-service preset reads models from its catalogue endpoint and runs Claude Code (${theme})`, async ({
    application,
  }, info) => {
    const token = 'synthetic-compatible-token'
    const server = await anthropicServer(() => [{ type: 'text', text: 'Reply from the preset.' }], {
      path: '/compatible/v1/models',
      token,
      models: [{ id: 'vendor-model', name: 'Vendor model' }],
    })
    const page = await application.firstWindow()
    const capture = (step: string) =>
      page.screenshot({ path: info.outputPath(`preset-${theme}-${step}.png`), scale: 'css' })
    try {
      await setAppearance(page, theme)
      const settings = await openSettings(page, 'global', 'providers')
      await settings.getByRole('button', { name: 'New custom connection', exact: true }).click()
      const form = settings.getByRole('region', { name: 'New custom connection', exact: true })
      const harness = form.getByRole('combobox', { name: 'Harness' })
      await expect(harness.locator('option')).toHaveText([
        'Codex',
        'Claude Code',
        'Google Gemini',
        'GitHub Copilot',
        'Cursor (Preview)',
      ])
      await expect(harness).toHaveValue('claude-code')
      const quickFill = form.getByRole('group', { name: 'Quick fill', exact: true })
      const spacing = await form.evaluate((region) => {
        const pair = (labelText: string) => {
          const label = Array.from(region.querySelectorAll('.field')).find(
            (element) => element.textContent?.trim() === labelText,
          )
          if (!label) throw new Error(`Missing field label: ${labelText}`)
          const control =
            label instanceof HTMLLabelElement && label.htmlFor
              ? document.getElementById(label.htmlFor)
              : label.nextElementSibling
          if (!control) throw new Error(`Missing control for: ${labelText}`)
          const labelRect = label.getBoundingClientRect()
          const controlRect = control.getBoundingClientRect()
          return {
            label: labelText,
            labelTop: labelRect.top,
            labelBottom: labelRect.bottom,
            controlTop: controlRect.top,
            controlBottom: controlRect.bottom,
            ownGap: Math.round(controlRect.top - labelRect.bottom),
          }
        }
        const pairs = [
          'Connection name (required)',
          'Harness',
          'Quick fill',
          'Endpoint (required)',
          'Model catalogue endpoint (optional)',
        ].map(pair)
        const secretRow = region.querySelector('.provider-secret-row')!
        const secretInput = secretRow
          .querySelector('input[type="password"]')!
          .getBoundingClientRect()
        const removeButton = secretRow.querySelector('button')!.getBoundingClientRect()
        return {
          pairs: pairs.map((current, index) => ({
            label: current.label,
            ownGap: current.ownGap,
            gapFromPrevious:
              index === 0 ? null : Math.round(current.labelTop - pairs[index - 1]!.controlBottom),
          })),
          secretRemoveDelta: Math.abs(Math.round(removeButton.bottom - secretInput.bottom)),
        }
      })
      for (const entry of spacing.pairs) {
        expect(entry.ownGap, entry.label).toBeGreaterThanOrEqual(4)
        expect(entry.ownGap, entry.label).toBeLessThanOrEqual(8)
        if (entry.gapFromPrevious !== null)
          expect(entry.gapFromPrevious, entry.label).toBeGreaterThan(entry.ownGap)
      }
      expect(spacing.secretRemoveDelta).toBeLessThanOrEqual(2)
      await expect(quickFill.getByRole('button')).toHaveText([
        'Anthropic',
        'Zhipu GLM',
        'DeepSeek',
        'MiniMax',
        'Kimi (Moonshot)',
        'Alibaba Bailian',
      ])
      const vendorImagesDecoded = await quickFill
        .locator('img.provider-logo')
        .evaluateAll((images) =>
          Promise.all(
            images.map(async (image) => {
              if (!(image instanceof HTMLImageElement)) return false
              await image.decode()
              return image.naturalWidth > 0
            }),
          ),
        )
      expect(vendorImagesDecoded.every(Boolean)).toBe(true)
      const endpoint = form.getByRole('textbox', { name: 'Endpoint (required)' })
      const catalogue = form.getByRole('textbox', { name: 'Model catalogue endpoint (optional)' })
      await expect(catalogue).toHaveValue('')
      const kimiChip = quickFill.getByRole('button', { name: 'Kimi (Moonshot)', exact: true })
      await kimiChip.click()
      await expect(kimiChip).toHaveAttribute('aria-pressed', 'true')
      await expect(endpoint).toHaveValue('https://api.moonshot.cn/anthropic')
      await expect(catalogue).toHaveValue('https://api.moonshot.cn/v1')
      await expect(form.getByRole('combobox', { name: 'Authentication' })).toHaveCount(0)
      await expect(form.getByRole('textbox', { name: 'Variable name' })).toHaveValue(
        'ANTHROPIC_AUTH_TOKEN',
      )
      await form.getByRole('textbox', { name: 'Connection name (required)' }).fill('Kimi preset')
      await form.getByLabel('Secret value', { exact: true }).fill(token)

      const compactShorthand = form
        .getByRole('group', { name: 'Variable shorthands', exact: true })
        .getByRole('button', { name: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', exact: true })
      await compactShorthand.click()
      await expect(compactShorthand).toBeDisabled()
      await expect(form.getByRole('textbox', { name: 'Variable name' }).last()).toHaveValue(
        'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
      )
      const secretInputs = form.getByLabel('Secret value', { exact: true })
      await expect(secretInputs).toHaveCount(2)
      await expect(secretInputs.last()).toHaveValue('128000')
      const eyeToggle = form.getByRole('button', { name: 'Show secret values', exact: true })
      await expect(eyeToggle).toHaveAttribute('aria-pressed', 'false')
      await expect(secretInputs.first()).toHaveAttribute('type', 'password')
      await expect(secretInputs.last()).toHaveAttribute('type', 'password')
      await form.scrollIntoViewIfNeeded()
      await capture('1-preset-prefilled')

      await eyeToggle.click()
      await expect(eyeToggle).toHaveAttribute('aria-pressed', 'true')
      await expect(secretInputs.first()).toHaveAttribute('type', 'text')
      await expect(secretInputs.last()).toHaveAttribute('type', 'text')
      await capture('2-values-revealed')
      await eyeToggle.click()
      await expect(eyeToggle).toHaveAttribute('aria-pressed', 'false')
      await expect(secretInputs.first()).toHaveAttribute('type', 'password')
      await expect(secretInputs.last()).toHaveAttribute('type', 'password')

      // The draft keeps its quick-fill selection while endpoints are pointed at the fixture,
      // and the catalogue may not move the credential to another site.
      await endpoint.fill(server.url)
      await expect(kimiChip).toHaveAttribute('aria-pressed', 'true')
      await form.getByRole('button', { name: 'Save connection', exact: true }).click()
      await expect(form.getByRole('status')).toHaveText(
        'Use a model catalogue endpoint on the same site as the endpoint.',
      )
      await capture('3-other-site-rejected')
      await catalogue.fill(`${server.url}/compatible/v1`)
      await expect(form.getByRole('status')).toBeEmpty()
      await form.getByRole('button', { name: 'Save connection', exact: true }).click()

      const row = settings
        .getByRole('region', { name: 'Custom connections' })
        .locator('.provider-row')
      await expect(row.getByRole('status')).toHaveText('Not checked')
      expect(server.traffic).toEqual([])
      await capture('4-saved')
      await row.getByRole('button', { name: 'Check Kimi preset' }).click()
      await expect(row.getByRole('status')).toHaveText('Connected')
      expect(server.traffic).toEqual([
        { method: 'GET', path: '/compatible/v1/models', authorization: `Bearer ${token}` },
      ])
      await capture('5-checked')
      const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
      const profile = (await snapshot()).providers![0]!
      expect(profile).toMatchObject({
        name: 'Kimi preset',
        environmentNames: ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'],
        provider: {
          type: 'anthropic',
          baseUrl: server.url,
          catalogUrl: `${server.url}/compatible/v1`,
          authType: 'bearer',
        },
      })
      expect(JSON.stringify(await snapshot())).not.toContain(token)

      await settings.getByRole('button', { name: 'Edit Kimi preset' }).click()
      const editor = settings.getByRole('region', { name: 'Edit connection' })
      await expect(editor.getByRole('textbox', { name: 'Endpoint (required)' })).toBeDisabled()
      const savedCatalogue = editor.getByRole('textbox', {
        name: 'Model catalogue endpoint (optional)',
      })
      await expect(savedCatalogue).toBeDisabled()
      await expect(savedCatalogue).toHaveValue(`${server.url}/compatible/v1`)
      await expect(editor.getByRole('combobox', { name: 'Harness' })).toBeDisabled()
      await expect(editor.getByRole('combobox', { name: 'Harness' })).toHaveValue('claude-code')
      await expect(editor.getByRole('group', { name: 'Quick fill', exact: true })).toHaveCount(0)
      const editEye = editor.getByRole('button', { name: 'Show secret values', exact: true })
      await editEye.click()
      await expect(editor.getByLabel('Secret value', { exact: true }).first()).toHaveValue('')
      await expect(editor.getByLabel('Secret value', { exact: true }).last()).toHaveValue('')
      await editEye.click()
      await editor.scrollIntoViewIfNeeded()
      await capture('6-edit-locked')
      await editor.getByRole('button', { name: 'Cancel', exact: true }).click()

      await settings.getByRole('button', { name: 'Back to chat', exact: true }).click()
      const modelSettings = await openAgentSettings(page, 'cohort')
      await modelSettings
        .getByRole('combobox', { name: 'Provider', exact: true })
        .selectOption({ label: profile.name })
      const model = modelSettings.getByRole('combobox', { name: 'Model', exact: true })
      await expect(model.getByRole('option', { name: 'Vendor model' })).toBeAttached()
      await model.selectOption('vendor-model')
      await expect
        .poll(async () => (await snapshot()).personal?.team.members[0])
        .toMatchObject({ provider: { type: 'profile', id: profile.id }, model: 'vendor-model' })
      await capture('7-model-from-catalogue')

      // Instant enables every built-in service. GitHub, Git and Fetch would reach
      // the public network and a signed-in GitHub account, so the turn keeps only
      // the local ones and must touch nothing but the fixture.
      const tools = await openAgentSettings(page, 'cohort', 'Tools')
      for (const service of ['fetch', 'git', 'github'])
        await tools.getByRole('checkbox', { name: `Use ${service} tools`, exact: true }).uncheck()
      await expect
        .poll(async () =>
          [...((await snapshot()).personal?.team.members[0]?.tools?.builtins ?? [])].sort(),
        )
        .toEqual(['filesystem', 'shell'])
      await page.keyboard.press('Escape')
      await page
        .getByRole('textbox', { name: 'Message', exact: true })
        .fill('Use only the configured endpoint.')
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      await expect(page.getByText('Reply from the preset.', { exact: true })).toBeVisible()
      await expect.poll(async () => (await snapshot()).agentRuns?.length ?? 0).toBe(0)
      await capture('8-reply')
      expect(server.requests.length).toBeGreaterThanOrEqual(1)
      for (const request of server.requests) {
        expect(request.model).toBe('vendor-model')
        expect(request.headers.authorization).toBe(`Bearer ${token}`)
        expect(request.headers['x-api-key']).toBeUndefined()
        expect(
          request.tools
            .map((tool) => tool.name)
            .filter((name) => /__(fetch|git|github)__/.test(name)),
        ).toEqual([])
      }
      expect(new Set(server.traffic.map(({ method, path }) => `${method} ${path}`))).toEqual(
        new Set(['GET /compatible/v1/models', 'POST /v1/messages']),
      )
    } finally {
      await server.close()
    }
  })
}

test('bundled Copilot authenticates to the selected Chat Completions endpoint using its environment key', async ({
  application,
}, info) => {
  const server = await codexServer(() => [codexResponse('Reply from the custom endpoint.')])
  const key = 'synthetic-chat-completions-key'
  try {
    const page = await application.firstWindow()
    await setAppearance(page, 'dark')
    const settings = await openSettings(page, 'global', 'providers')
    await settings.getByRole('button', { name: 'New custom connection', exact: true }).click()
    const form = settings.getByRole('region', { name: 'New custom connection', exact: true })
    await form
      .getByRole('textbox', { name: 'Connection name (required)' })
      .fill('Chat Completions fixture')
    await form.getByRole('combobox', { name: 'Harness' }).selectOption('copilot')
    await form.getByRole('button', { name: 'Ollama / OpenAI Chat', exact: true }).click()
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('copilot-quick-fill.png'), scale: 'css' })
    await form.getByRole('textbox', { name: 'Endpoint (required)' }).fill(server.url)
    await form
      .getByRole('textbox', { name: 'API key variable (optional for local servers)' })
      .fill('OPENAI_API_KEY')
    await form.getByLabel('Secret value', { exact: true }).fill(key)
    await form.getByRole('button', { name: 'Save connection', exact: true }).click()
    await expect(
      settings.getByRole('button', { name: 'Edit Chat Completions fixture' }),
    ).toBeVisible()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const profile = (await snapshot()).providers!.find(
      (item) => item.name === 'Chat Completions fixture',
    )!
    await settings.getByRole('button', { name: 'Back to chat', exact: true }).click()
    const browserWindow = await application.browserWindow(page)
    await browserWindow.evaluate((window) => window.setSize(900, 620))
    const modelSettings = await openAgentSettings(page, 'cohort')
    await expect(modelSettings.getByRole('button', { name: 'New custom connection' })).toHaveCount(
      0,
    )
    await expect(modelSettings.getByLabel('Secret value', { exact: true })).toHaveCount(0)
    const provider = modelSettings.getByRole('combobox', { name: 'Provider', exact: true })
    await expect(provider).not.toHaveValue(`profile:${profile.id}`)
    await provider.selectOption({ label: profile.name })
    await modelSettings
      .getByRole('combobox', { name: 'Model', exact: true })
      .selectOption('gpt-5.3-codex')
    await expect
      .poll(async () => (await snapshot()).personal?.team.members[0]?.provider)
      .toEqual({ type: 'profile', id: profile.id })
    await expect(provider).toBeInViewport()
    await page.screenshot({ path: info.outputPath('instant-saved-connections.png'), scale: 'css' })
    await page.keyboard.press('Escape')
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Use only the configured endpoint.')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(page.getByText('Reply from the custom endpoint.', { exact: true })).toBeVisible()
    await expect.poll(async () => (await snapshot()).agentRuns?.length ?? 0).toBe(0)
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${key}`)
  } finally {
    await server.close()
  }
})

test('Codex Ollama quick fill configures a keyless Responses endpoint and checks its catalogue', async ({
  application,
}, info) => {
  const probes: { url?: string; authorization?: string }[] = []
  const server = createServer((request, response) => {
    probes.push({ url: request.url, authorization: request.headers.authorization })
    const valid =
      request.method === 'GET' && request.url === '/v1/models' && !request.headers.authorization
    response.writeHead(valid ? 200 : 400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ id: 'qwen3-coder', name: 'Qwen 3 Coder' }] }))
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP fixture address.')
    const page = await application.firstWindow()
    for (const theme of ['light', 'dark'] as const) {
      await setAppearance(page, theme)
      const settings = await openSettings(page, 'global', 'providers')
      await settings.getByRole('button', { name: 'New custom connection', exact: true }).click()
      const form = settings.getByRole('region', { name: 'New custom connection', exact: true })
      await form.getByRole('textbox', { name: 'Connection name (required)' }).fill('Local Ollama')
      await form.getByRole('combobox', { name: 'Harness' }).selectOption('codex')
      const quickFill = form.getByRole('group', { name: 'Quick fill', exact: true })
      await expect(quickFill.getByRole('button')).toHaveText(['OpenAI Responses', 'Ollama'])
      const ollamaChip = quickFill.getByRole('button', { name: 'Ollama', exact: true })
      await ollamaChip.click()
      await expect(ollamaChip).toHaveAttribute('aria-pressed', 'true')
      await expect(form.getByRole('textbox', { name: 'Endpoint (required)' })).toHaveValue(
        'http://127.0.0.1:11434/v1',
      )
      await expect(
        form.getByRole('textbox', { name: 'API key variable (optional for local servers)' }),
      ).toHaveValue('')
      await expect(form.getByRole('textbox', { name: 'Variable name' })).toHaveCount(0)
      await form.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: info.outputPath(`codex-ollama-quick-fill-${theme}.png`),
        scale: 'css',
      })
      if (theme === 'light') {
        await form.getByRole('button', { name: 'Cancel', exact: true }).click()
        continue
      }
      await form
        .getByRole('textbox', { name: 'Endpoint (required)' })
        .fill(`http://127.0.0.1:${address.port}/v1`)
      await form.getByRole('button', { name: 'Save connection', exact: true }).click()
      const row = settings
        .getByRole('region', { name: 'Custom connections' })
        .locator('.provider-row')
      await expect(row.getByText('Local Ollama', { exact: true })).toBeVisible()
      await row.getByRole('button', { name: 'Check Local Ollama' }).click()
      await expect(row.getByRole('status')).toHaveText('Connected')
      expect(probes).toEqual([{ url: '/v1/models', authorization: undefined }])
      const snapshot = await page.evaluate(() => window.cohort.bootstrap())
      expect(snapshot.providers?.[0]).toMatchObject({
        name: 'Local Ollama',
        environmentNames: [],
        provider: {
          type: 'openai',
          wireApi: 'responses',
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
        },
      })
    }
  } finally {
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
  }
})
