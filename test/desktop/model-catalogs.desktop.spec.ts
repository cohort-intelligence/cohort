import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Locator } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState } from '../support/feedback'
import { openSettings, openTeamSettings, setAppearance } from '../support/settings'
import { SettingsStore } from '../../src/main/storage/settings-store'
import { teamSchema } from '../../src/shared/contracts'
import { initialModelConnections } from '../../src/shared/model-connections'

function catalogueState() {
  const state = feedbackState()
  state.agentRuns = []
  state.modelConnections = initialModelConnections().map((source) => ({
    ...source,
    status: 'ready' as const,
    authenticated: true,
    modelsError: null,
    models: [
      {
        id: `${source.provider}-first`,
        name: `${source.name} first`,
        isDefault: true,
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['low' as const, 'high' as const],
      },
      {
        id: `${source.provider}-second`,
        name: `${source.name} second`,
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['high' as const],
      },
    ],
  }))
  state.connection = {
    status: 'ready',
    authenticated: true,
    error: null,
    models: state.modelConnections[0]!.models,
  }
  state.projects[0]!.team.members = state.projects[0]!.team.members.map((member) => ({
    ...member,
    model: null,
    reasoningEffort: null,
  }))
  return state
}

async function available(control: Locator) {
  await expect(control).toBeVisible()
  await expect(control).toBeEnabled()
  return control
    .locator('option')
    .evaluateAll((options) =>
      options.flatMap((option) =>
        option instanceof HTMLOptionElement && option.value && !option.disabled
          ? [option.value]
          : [],
      ),
    )
}

test('the composer summarizes the selected model at wide and narrow widths', async ({
  openFeedback,
}, info) => {
  const state = catalogueState()
  const codex = state.modelConnections!.find((entry) => entry.provider === 'codex')!
  Object.assign(codex.models[0]!, {
    name: 'GPT-6.2 Sol',
    supportedReasoningEfforts: ['high', 'max'],
  })
  const longModelName = 'GPT-6.2 Sol with a long deployment label for reviewing project changes'
  codex.models[1]!.name = longModelName
  Object.assign(state.projects[0]!.team.members[0]!, {
    provider: { type: 'codex' },
    model: 'codex-first',
    reasoningEffort: 'max',
  })
  const page = await openFeedback(state)
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const logo = runtime.locator('.provider-logo')
  const modelName = runtime.locator('.agent-runtime-model-name')
  const effortLabel = runtime.locator('.agent-runtime-effort')
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Review the proposed changes.')

  for (const [theme, width, height] of [
    ['light', 1280, 760],
    ['dark', 760, 620],
  ] as const) {
    await page.setViewportSize({ width, height })
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(runtime).toBeInViewport()
    await expect(logo).toBeVisible()

    const iconShot = await logo.screenshot({ animations: 'disabled', scale: 'css' })
    const surfaceShot = await logo.screenshot({
      animations: 'disabled',
      scale: 'css',
      style: '.agent-runtime-trigger .provider-logo { opacity: 0 }',
    })
    const { cornerDifference, markDifference } = await page.evaluate(
      async ({ icon, surface }) => {
        async function pixels(bytes: number[]) {
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
          )
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
          const context = canvas.getContext('2d')!
          context.drawImage(bitmap, 0, 0)
          bitmap.close()
          return context.getImageData(0, 0, canvas.width, canvas.height)
        }

        const { data: logoPixels, width, height } = await pixels(icon)
        const { data: surfacePixels } = await pixels(surface)
        const difference = (pixel: number) =>
          Math.max(
            ...[0, 1, 2].map((channel) => {
              const index = pixel * 4 + channel
              return Math.abs(logoPixels[index]! - surfacePixels[index]!)
            }),
          )
        return {
          cornerDifference: Math.max(
            ...[0, width - 1, (height - 1) * width, height * width - 1].map(difference),
          ),
          markDifference: Math.max(
            ...Array.from({ length: width * height }, (_, i) => difference(i)),
          ),
        }
      },
      { icon: [...iconShot], surface: [...surfaceShot] },
    )
    expect(cornerDifference).toBeLessThanOrEqual(3)
    expect(markDifference).toBeGreaterThan(48)

    await expect(modelName).toHaveText('GPT-6.2 Sol')
    await expect(effortLabel).toHaveText('Max')
    expect(await effortLabel.evaluate((label) => getComputedStyle(label, '::before').content)).toBe(
      '"\u00b7" / ""',
    )
    await expect(runtime).toHaveAccessibleDescription(
      /GPT-6\.2 Sol, Codex\. Reasoning effort: Max\./,
    )
    const [icon, label, effort] = await Promise.all([
      logo.boundingBox(),
      modelName.boundingBox(),
      effortLabel.boundingBox(),
    ])
    expect(icon!.x + icon!.width).toBeLessThan(label!.x)
    expect(label!.x + label!.width).toBeLessThan(effort!.x)
    await page.locator('.composer').screenshot({
      path: info.outputPath(`composer-model-${theme}.png`),
      animations: 'disabled',
      scale: 'css',
    })
  }

  await runtime.press('Enter')
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const reasoning = settings.getByRole('combobox', { name: 'Reasoning effort', exact: true })
  await expect(reasoning).toHaveValue('max')
  await reasoning.selectOption('high')
  await expect(effortLabel).toHaveText('High')
  await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('codex-second')
  await expect(modelName).toHaveText(longModelName)
  await expect(runtime).toHaveAttribute('title', new RegExp(longModelName.replaceAll('.', '\\.')))
  expect(await modelName.evaluate((label) => label.scrollWidth > label.clientWidth)).toBe(true)
  await expect(effortLabel).toBeInViewport()
  await reasoning.selectOption('')
  await expect(effortLabel).toHaveCount(0)
  await reasoning.press('Escape')
  await expect(settings).toBeHidden()
  await expect(runtime).toBeFocused()
  await expect(message).toHaveValue('Review the proposed changes.')
})

test('saved Claude long variants stay selected until explicitly reset', async ({
  openFeedback,
}) => {
  const state = catalogueState()
  const account = state.modelConnections!.find((entry) => entry.provider === 'claude-code')!
  account.models[0]!.contextWindows = { longAliases: ['sonnet[1m]'], longTokens: 1000000 }
  Object.assign(state.projects[0]!.team.members[0]!, {
    provider: { type: 'claude-code' },
    model: 'sonnet[1m]',
  })
  const page = await openFeedback(state)
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'claude-code-first',
  )
  const context = settings.getByRole('combobox', { name: 'Context window' })
  await expect(context).toHaveValue('long')
  await context.selectOption('')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.model,
    )
    .toBe('claude-code-first')
  await expect(context).toHaveValue('')
})

test('native Provider catalogues drive Team defaults, members and conversation selectors without manual IDs', async ({
  openFeedback,
}) => {
  const state = catalogueState()
  for (const account of state.modelConnections!) {
    if (account.provider === 'codex')
      account.models[0]!.contextWindows = { defaultTokens: 272000, longTokens: 872000 }
    if (account.provider === 'claude-code')
      account.models[0]!.contextWindows = { defaultTokens: 200000, longTokens: 1000000 }
  }
  const project = state.projects[0]!
  Object.assign(project.team.members[0]!, {
    settingsMode: 'explicit',
    provider: { type: 'copilot' },
  })
  project.team = teamSchema.parse(project.team)
  const page = await openFeedback(state)
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const savedTeam = () =>
    page.evaluate(async () => (await window.cohort.bootstrap()).projects[0]!.team)
  for (const source of ['copilot', 'codex', 'claude-code'] as const) {
    const teamSettings = await openSettings(page, 'repository')
    await openTeamSettings(teamSettings)
    const defaults = teamSettings.getByRole('region', {
      name: 'Team runtime defaults',
      exact: true,
    })
    const provider = source
    await defaults.getByRole('combobox', { name: 'Provider', exact: true }).selectOption(provider)
    const defaultModel = defaults.getByRole('combobox', { name: 'Default model', exact: true })
    await expect(defaultModel).toBeEnabled()
    expect(await available(defaultModel)).toEqual([`${source}-first`, `${source}-second`])
    await expect(
      defaults.locator('input[name="model"], textarea[name="model"], datalist'),
    ).toHaveCount(0)
    await defaultModel.selectOption(`${source}-first`)
    const editor = teamSettings.locator('.team-agent-editor')
    const memberModel = editor.getByRole('combobox', { name: 'Model', exact: true })
    if (!(await memberModel.isVisible()))
      await editor
        .locator('summary')
        .filter({ hasText: /^Runtime/ })
        .click()
    await editor.getByRole('combobox', { name: 'Provider', exact: true }).selectOption(provider)
    expect(await available(memberModel)).toEqual([`${source}-first`, `${source}-second`])
    await memberModel.selectOption(`${source}-first`)
    if (source !== 'copilot')
      await editor.getByRole('combobox', { name: 'Context window' }).selectOption('long')
    await editor
      .getByRole('combobox', { name: 'Reasoning effort', exact: true })
      .selectOption('low')
    await teamSettings.getByRole('button', { name: 'Save Team', exact: true }).click()
    await expect
      .poll(async () => (await savedTeam()).members[0])
      .toMatchObject({ model: `${source}-first`, reasoningEffort: 'low' })
    expect((await savedTeam()).defaults.model).toBe(`${source}-first`)
    await teamSettings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await runtime.click()
    const model = settings.getByRole('combobox', { name: 'Model', exact: true })
    expect(await available(model)).toEqual([`${source}-first`, `${source}-second`])
    await expect(
      settings.locator('input[name="model"], textarea[name="model"], datalist'),
    ).toHaveCount(0)
    const context = settings.getByRole('combobox', { name: 'Context window' })
    if (source !== 'copilot') {
      await expect(context).toHaveValue('long')
      await expect(context.locator('option:checked')).toHaveText(
        source === 'codex' ? 'Long context (872K)' : 'Long context (1M)',
      )
      await page.screenshot({ path: test.info().outputPath(`${source}-long.png`), scale: 'css' })
    }
    await model.selectOption(`${source}-second`)
    await expect(context).toHaveCount(0)
    await expect(
      settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }),
    ).toHaveValue('')
    await settings
      .getByRole('combobox', { name: 'Reasoning effort', exact: true })
      .selectOption('high')
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
      )
      .toMatchObject({ model: `${source}-second`, reasoningEffort: 'high' })
    await page.screenshot({ path: test.info().outputPath(`${source}-catalogue.png`) })
    await page.keyboard.press('Escape')
    await expect(runtime.locator('.provider-logo')).toBeVisible()
    await expect(runtime.locator('.agent-runtime-model-name')).toHaveText(
      `${state.modelConnections!.find((entry) => entry.provider === source)!.name} second`,
    )
    await expect(runtime.locator('.agent-runtime-effort')).toHaveText('High')
  }
})

test('a failed native catalogue preserves login and the selected model, then retry enables the dropdown', async ({
  openFeedback,
}) => {
  const state = catalogueState()
  const source = state.modelConnections!.find((entry) => entry.provider === 'codex')!
  const models = source.models
  source.models = []
  source.modelsError = 'Codex catalogue is unavailable.'
  Object.assign(state.projects[0]!.team.members[0]!, {
    provider: { type: 'codex' },
    model: 'codex-first',
  })
  const page = await openFeedback(state)
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  await expect(model).toBeDisabled()
  await expect(model).toHaveValue('codex-first')
  await expect(
    settings.getByRole('alert').filter({ hasText: 'Codex catalogue is unavailable.' }),
  ).toBeVisible()
  await expect(settings.locator('input[name="model"], datalist')).toHaveCount(0)
  expect(
    (await page.evaluate(() => window.cohort.bootstrap())).modelConnections?.find(
      (entry) => entry.provider === 'codex',
    ),
  ).toMatchObject({ status: 'ready', authenticated: true })
  await page.evaluate(
    (models) => Reflect.get(window.cohort, 'setModelCatalogue')({ type: 'codex' }, models),
    models,
  )
  await settings.getByRole('button', { name: 'Retry models', exact: true }).click()
  await expect(model).toBeEnabled()
  await expect(model).toHaveValue('codex-first')
  expect(await available(model)).toEqual(['codex-first', 'codex-second'])
  await model.selectOption('codex-second')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.model,
    )
    .toBe('codex-second')
})

test('an unavailable saved model is not replaced or autosaved and only a real catalogue option can replace it', async ({
  openFeedback,
}) => {
  const state = catalogueState()
  Object.assign(state.projects[0]!.team.members[0]!, {
    provider: { type: 'codex' },
    model: 'retired-model',
  })
  const page = await openFeedback(state)
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  await expect(model).toHaveValue('retired-model')
  await expect(model).toHaveAttribute('aria-invalid', 'true')
  await expect(model.locator('option[value="retired-model"]')).toHaveAttribute('disabled', '')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  await model.selectOption('codex-first')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.model,
    )
    .toBe('codex-first')
  await expect(model.locator('option[value="retired-model"]')).toHaveCount(0)
  await expect(model).not.toHaveAttribute('aria-invalid', 'true')
})

test('the composer saves a replacement without changing another Agent on the retired model', async ({
  application,
  directory,
}, info) => {
  const source = join(directory, 'project')
  const retirementMarker = join(directory, 'retire-model')
  await mkdir(source)
  await application.evaluate(
    ({ dialog }, { source, retirementMarker, sdkPath }) => {
      const { createRequire } = process.getBuiltinModule('node:module')!
      const { existsSync } = process.getBuiltinModule('node:fs')!
      const { CopilotClient }: typeof import('@github/copilot-sdk') =
        createRequire(sdkPath)(sdkPath)
      CopilotClient.prototype.start = async () => {}
      CopilotClient.prototype.stop = async () => []
      CopilotClient.prototype.getAuthStatus = async () => ({ isAuthenticated: true })
      CopilotClient.prototype.listModels = async () =>
        [
          { id: 'retired-model', name: 'Retired model' },
          { id: 'replacement-model', name: 'Replacement model' },
        ]
          .filter((model) => model.id !== 'retired-model' || !existsSync(retirementMarker))
          .map((model) => ({
            ...model,
            capabilities: {
              supports: { vision: false, reasoningEffort: false },
              limits: { max_context_window_tokens: 32_000 },
            },
          }))
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
    },
    {
      source,
      retirementMarker,
      sdkPath: fileURLToPath(import.meta.resolve('@github/copilot-sdk')),
    },
  )

  const page = await application.firstWindow()
  const opened = await page.evaluate(() => window.cohort.openProject())
  const project = opened.projects[0]!
  const team = project.team
  team.defaults.model = 'retired-model'
  team.members.push({
    id: 'reviewer',
    name: 'Reviewer',
    prompt: 'Review independently.',
    model: null,
    plugins: [],
  })
  await page.evaluate(
    async ({ projectId, team }) => {
      await window.cohort.listProviderModels({ type: 'copilot' })
      await window.cohort.command({ type: 'save-team', projectId, team })
    },
    { projectId: project.id, team },
  )
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  await runtime.click()
  await expect(model).toHaveValue('retired-model')
  await writeFile(retirementMarker, '')
  await settings.getByRole('button', { name: 'Refresh models', exact: true }).click()
  await expect(model).toHaveAttribute('aria-invalid', 'true')
  await expect(settings.getByRole('alert')).toHaveText(/This model is no longer available/)
  expect(await available(model)).toEqual(['replacement-model'])
  await page.screenshot({ path: info.outputPath('01-unavailable-model.png'), scale: 'css' })

  await model.selectOption('replacement-model')
  await expect(runtime).toHaveAccessibleDescription(/Replacement model/)
  await expect(settings.getByRole('alert')).toHaveCount(0)
  const { team: saved } = await new SettingsStore(join(directory, 'data')).repository(project.id)
  expect(saved).toEqual({
    ...team,
    members: [
      { ...team.members[0], model: 'replacement-model', reasoningEffort: null },
      team.members[1],
    ],
  })
  await page.screenshot({ path: info.outputPath('02-replacement-saved.png'), scale: 'css' })

  await page.reload()
  await expect(runtime).toHaveAccessibleDescription(/Replacement model/)
  await page.screenshot({ path: info.outputPath('03-saved-after-reload.png'), scale: 'css' })
})
