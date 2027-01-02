import { expect } from '@playwright/test'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import { test } from '../support/feedback-test'
import { feedbackApproval, feedbackState } from '../support/feedback'
import { openSettings, openTeamSettings, setAppearance } from '../support/settings'
import { SETTINGS_FILENAME } from '../../src/shared/brand'
import { StoragePaths } from '../../src/main/storage/paths'
import { teamSchema } from '../../src/shared/contracts'

test('Settings removes introductory prose while keeping labels and safety notices', async ({
  openFeedback,
}, testInfo) => {
  const page = await openFeedback(feedbackState())
  const settings = await openSettings(page)
  await expect(settings.getByRole('combobox', { name: 'Appearance', exact: true })).toBeVisible()
  await expect(
    settings.getByRole('checkbox', { name: 'Reduce transparency', exact: true }),
  ).toBeVisible()
  await expect(settings.locator('[id$="-appearance-panel"] p')).toHaveCount(0)
  await settings.screenshot({ path: testInfo.outputPath('concise-appearance.png') })

  await openSettings(page, 'global', 'providers')
  const providers = settings.locator('.providers-settings')
  await expect(providers.locator(':scope > p')).toHaveCount(0)
  await providers.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await providers.getByRole('combobox', { name: 'Harness', exact: true }).selectOption('copilot')
  await providers.getByRole('button', { name: 'Ollama / OpenAI Chat', exact: true }).click()
  await expect(providers.getByText('Values are encrypted and never shown again.')).toBeVisible()
  await expect(
    providers.getByRole('textbox', {
      name: 'API key variable (optional for local servers)',
      exact: true,
    }),
  ).toBeVisible()
  await settings.screenshot({ path: testInfo.outputPath('concise-providers.png') })

  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  const plugins = settings.getByRole('region', { name: 'Skills & MCP', exact: true })
  await expect(plugins.locator(':scope > p')).toHaveText([
    "Choose what to use in each Agent's settings.",
  ])
  await expect(settings.getByRole('button', { name: 'Add Skill', exact: true })).toBeVisible()
  await openSettings(page, 'repository')
  await expect(settings.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible()
  await expect(settings.getByRole('textbox', { name: 'Team name', exact: true })).toHaveCount(0)
  await expect(
    settings.getByRole('heading', { name: 'Runtime defaults', exact: true }),
  ).toBeHidden()
  await openTeamSettings(settings)
  await expect(
    settings.getByRole('heading', { name: 'Runtime defaults', exact: true }),
  ).toBeVisible()
  await expect(settings.getByRole('textbox', { name: 'Team name', exact: true })).toHaveCount(0)
  await expect(settings).toContainText('never in Team definitions.')
  await expect(
    settings.getByText(/Every member automatically has a permanent Agent tab/),
  ).toHaveCount(0)
  await settings.screenshot({ path: testInfo.outputPath('concise-team.png') })
})

test('Team JSON editing keeps its draft exclusive through mode switches and failed saves', async ({
  application,
  openFeedback,
}) => {
  const state = feedbackState()
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.setSize(900, 620))
  await setAppearance(page, 'light')
  await openSettings(page, 'repository')
  const panel = page.locator('.team-panel')
  const name = panel.getByRole('textbox', { name: 'Name', exact: true })
  await name.fill('Card-side Coordinator draft')
  await name.evaluate((element) => element.setAttribute('data-json-owner', 'retained'))
  await panel.getByRole('button', { name: 'Edit JSON', exact: true }).click()
  const json = panel.getByRole('textbox', { name: 'Team Definition JSON', exact: true })
  const visual = panel.getByRole('button', { name: 'Use visual editor', exact: true })
  const edited = teamSchema.parse(JSON.parse(await json.inputValue()))
  edited.members[0]!.prompt = 'Instructions edited only in JSON.'
  const configuration = JSON.stringify(edited, null, 2)
  await json.fill(configuration)
  await expect(name).toBeHidden()
  await expect(panel.locator('.team-visual-editor')).toBeHidden()
  await expect(panel.locator('.plugin-editor')).toBeHidden()
  await json.focus()
  await json.press('Shift+Tab')
  await expect(visual).toBeFocused()
  await json.fill(`${configuration} invalid`)
  await visual.click()
  await expect(json).toHaveValue(`${configuration} invalid`)
  await expect(panel.getByRole('alert')).toContainText('Invalid JSON')
  const invalidTeam = structuredClone(edited)
  invalidTeam.members[0]!.prompt = ''
  const invalidConfiguration = JSON.stringify(invalidTeam, null, 2)
  await json.fill(invalidConfiguration)
  await visual.click()
  await expect(json).toHaveValue(invalidConfiguration)
  await expect(panel.getByRole('alert')).toBeVisible()
  await json.fill(configuration)
  await visual.click()
  await expect(json).toBeHidden()
  await expect(panel.locator('input[data-json-owner="retained"]')).toHaveCount(1)
  await expect(name).toHaveValue('Card-side Coordinator draft')
  const instructions = panel.getByRole('textbox', { name: 'Instructions', exact: true })
  await expect(instructions).toHaveValue(edited.members[0]!.prompt)
  edited.members[0]!.name = 'Card edit after JSON'
  await name.fill(edited.members[0]!.name)
  await panel.getByRole('button', { name: 'Edit JSON', exact: true }).click()
  const combined = JSON.stringify(edited, null, 2)
  await expect(json).toHaveValue(combined)
  await setAppearance(page, 'dark')
  await openSettings(page, 'repository')
  await expect(json).toHaveValue(combined)
  await expect(name).toBeHidden()
  await page.evaluate(() =>
    Reflect.get(window.cohort, 'setSaveError')('Fixture Team save rejected'),
  )
  await panel.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('Team was not saved')
  await expect(json).toHaveValue(combined)
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    state.projects[0]!.team,
  )
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')(null))
  await panel.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect(json).toBeHidden()
  await expect(name).toHaveValue(edited.members[0]!.name)
  await expect(instructions).toHaveValue(edited.members[0]!.prompt)
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(edited)
})

test('Agent Team edits one Agent at a time and saves all member drafts together', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.connection.models = [
    { id: 'fixture-first', name: 'Fixture first' },
    { id: 'fixture-second', name: 'Fixture second' },
  ]
  Object.assign(state.projects[0]!.team.members[1]!, {
    settingsMode: 'explicit',
    provider: { type: 'copilot' },
    model: 'fixture-second',
  })
  const page = await openFeedback(state)
  const team = (await openSettings(page, 'repository')).getByRole('region', {
    name: 'Agent Team',
    exact: true,
  })
  const roster = team.getByRole('region', { name: 'Agents', exact: true })
  const coordinator = roster.getByRole('button', { name: 'Coordinator', exact: true })
  const reviewer = roster.getByRole('button', { name: /^Reviewer/ })
  const name = team.getByRole('textbox', { name: 'Name', exact: true })
  const instructions = team.getByRole('textbox', { name: 'Instructions', exact: true })
  const model = team.getByRole('combobox', { name: 'Model', exact: true })
  const runtime = team.locator('summary').filter({ hasText: /^Runtime/ })
  const save = team.getByRole('button', { name: 'Save Team', exact: true })
  await expect(coordinator).toHaveAttribute('aria-pressed', 'true')
  await expect(instructions).toHaveCount(1)
  await expect(model).toBeHidden()
  await expect(save).toBeInViewport()
  await instructions.fill('Coordinate the release.')
  await reviewer.focus()
  await reviewer.press('Enter')
  await expect(reviewer).toHaveAttribute('aria-pressed', 'true')
  await expect(reviewer).toBeFocused()
  await reviewer.press('Tab')
  await expect(name).toBeFocused()
  await name.fill('Reviewer Two')
  await expect(team.getByRole('combobox', { name: 'Role', exact: true })).toHaveCount(0)
  await instructions.fill('Review the release.')
  await runtime.click()
  await expect(model).toHaveValue('fixture-second')
  await coordinator.click()
  await expect(model).toBeHidden()
  await expect(instructions).toHaveValue('Coordinate the release.')
  await openTeamSettings(team)
  await team
    .getByRole('combobox', { name: 'Default model', exact: true })
    .selectOption('fixture-first')
  await reviewer.click()
  await expect(name).toHaveValue('Reviewer Two')
  await expect(instructions).toHaveValue('Review the release.')
  await runtime.click()
  await expect(model).toHaveValue('fixture-second')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    state.projects[0]!.team,
  )

  await save.click()
  await expect(team.getByText(/^Unsaved Team changes/)).toBeHidden()
  const persisted = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
  expect(persisted.defaults.model).toBe('fixture-first')
  expect(persisted.members[0]!.prompt).toBe('Coordinate the release.')
  expect(persisted.members[1]).toMatchObject({
    name: 'Reviewer Two',
    prompt: 'Review the release.',
    model: 'fixture-second',
    settingsMode: 'explicit',
  })
  expect(
    await page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().filter((command: { type: string }) =>
        ['save-team', 'save-agent'].includes(command.type),
      ),
    ),
  ).toEqual([expect.objectContaining({ type: 'save-team', team: persisted })])
})

test('compact Agent Team wraps the roster and moves focus safely after a draft removal', async ({
  application,
  openFeedback,
}) => {
  const state = feedbackState()
  state.projects[0]!.team.members.push({
    ...state.projects[0]!.team.members[1]!,
    id: 'long-name',
    name: `Long${'Agent'.repeat(10)}`,
  })
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.setSize(900, 620))
  await setAppearance(page, 'dark')
  const team = (await openSettings(page, 'repository')).locator('.team-panel')
  const roster = team.getByRole('region', { name: 'Agents', exact: true })
  const editor = team.locator('.team-agent-editor')
  const remove = editor.getByRole('button', { name: 'Remove Agent', exact: true })
  await expect(team.getByRole('button', { name: 'Save Team', exact: true })).toBeInViewport()
  expect((await editor.boundingBox())!.y).toBeGreaterThanOrEqual(
    (await roster.boundingBox())!.y + (await roster.boundingBox())!.height,
  )
  const longName = roster.getByRole('button', { name: /^LongAgent/ })
  await longName.click()
  await expect(editor).toHaveAccessibleName(state.projects[0]!.team.members.at(-1)!.name)
  expect(
    await team.evaluate((element) => {
      const scroller = element.closest('.settings-content')!
      return scroller.scrollWidth - scroller.clientWidth
    }),
  ).toBe(0)
  await remove.click()
  await expect(longName).toHaveCount(0)
  const coordinator = roster.getByRole('button', { name: 'Coordinator', exact: true })
  await expect(coordinator).toHaveAttribute('aria-pressed', 'true')
  await expect(coordinator).toBeFocused()
  await expect(editor.getByRole('button', { name: /^Remove/ })).toHaveCount(0)
  await team.getByRole('button', { name: 'Discard Team changes', exact: true }).click()
  await expect(longName).toBeVisible()
  await expect(coordinator).toHaveAttribute('aria-pressed', 'true')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    state.projects[0]!.team,
  )
})

test('sidebar footer stays compact and aligned in both themes and navigation sizes', async ({
  application,
  openFeedback,
}, testInfo) => {
  const page = await openFeedback(feedbackState())
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.setSize(900, 620))
  const footer = page.locator('.sidebar-footer')
  const entry = footer.getByRole('button', { name: 'Settings', exact: true })

  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    const layout = await footer.evaluate((element) => {
      const collapse = element.querySelector('.sidebar-collapse-button')
      const settings = element.querySelector('.settings-entry')
      if (!collapse || !settings) throw new Error('Sidebar footer controls are missing.')
      const left = collapse.getBoundingClientRect()
      const entry = settings.getBoundingClientRect()
      return {
        height: element.getBoundingClientRect().height,
        centerDifference: Math.abs(left.y + left.height / 2 - entry.y - entry.height / 2),
        settingsWidth: entry.width,
        settingsHeight: entry.height,
        gap: entry.x - left.right,
      }
    })
    expect(layout.centerDifference).toBeLessThanOrEqual(1)
    expect(layout.height).toBeLessThanOrEqual(48)
    expect(layout.settingsWidth).toBeGreaterThanOrEqual(32)
    expect(layout.settingsWidth).toBeLessThanOrEqual(36)
    expect(layout.settingsHeight).toBeGreaterThanOrEqual(32)
    expect(layout.gap).toBeGreaterThanOrEqual(8)
    await expect(entry).toHaveAttribute('title', 'Settings')
    await expect(entry).toBeInViewport()
    await expect(
      footer.getByRole('button', { name: 'Collapse project navigation', exact: true }),
    ).toBeVisible()
    await expect(footer.getByRole('button', { name: /^Model providers:/ })).toHaveCount(0)
    await footer.screenshot({ path: testInfo.outputPath(`sidebar-footer-${theme}.png`) })

    await footer.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
    const collapsed = await footer.evaluate((element) => {
      const controls = element.querySelectorAll('button')
      const expand = controls[0]!.getBoundingClientRect()
      const settings = controls[1]!.getBoundingClientRect()
      return {
        count: controls.length,
        centerDifference: Math.abs(expand.x + expand.width / 2 - settings.x - settings.width / 2),
        gap: settings.y - expand.bottom,
      }
    })
    expect(collapsed.count).toBe(2)
    expect(collapsed.centerDifference).toBeLessThanOrEqual(1)
    expect(collapsed.gap).toBeGreaterThanOrEqual(6)
    await expect(
      footer.getByRole('button', { name: 'Expand project navigation', exact: true }),
    ).toBeInViewport()
    await expect(entry).toBeInViewport()
    await entry.click()
    await expect(page.locator('.settings-page')).toBeVisible()
    await expect(entry).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(entry).toBeFocused()
    await footer.screenshot({ path: testInfo.outputPath(`sidebar-footer-collapsed-${theme}.png`) })
    await footer.getByRole('button', { name: 'Expand project navigation', exact: true }).click()
  }
})

test('Global and Repository settings save user-side YAML and survive renderer reloads', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const settings = await openSettings(page)
  const globalFile = join(directory, 'data', SETTINGS_FILENAME)
  expect((await page.evaluate(() => window.cohort.bootstrap())).settings?.globalPath).toBe(
    globalFile,
  )
  const scopes = settings.getByRole('tablist', { name: 'Settings scope', exact: true })
  await expect(scopes.getByRole('tab')).toHaveCount(1)
  await expect(settings.getByRole('tab', { name: /^Repository/ })).toHaveCount(0)
  await expect(settings.locator('[id$="-repository-panel"]')).toHaveCount(0)
  await expect(
    settings.getByText('Open a project to edit Repository settings.', { exact: true }),
  ).toHaveCount(0)
  const global = scopes.getByRole('tab', { name: 'Global', exact: true })
  await global.focus()
  await page.keyboard.press('ArrowRight')
  await expect(global).toBeFocused()
  await expect(global).toHaveAttribute('aria-selected', 'true')
  const selector = settings.getByRole('combobox', { name: 'Appearance', exact: true })
  await selector.selectOption('light')
  await expect(selector).toHaveValue('light')
  await expect(page.locator('.error-banner')).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(async () => parse(await readFile(globalFile, 'utf8')).appearance).toBe('light')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toBeHidden()
  await expect(
    page.locator('.workspace-header').getByRole('button', { name: 'Providers' }),
  ).toHaveCount(0)
  await openSettings(page)
  await expect(settings.getByRole('combobox', { name: 'Appearance', exact: true })).toHaveValue(
    'light',
  )
  await page.screenshot({ path: testInfo.outputPath('settings-appearance.png') })
  const nativeWindow = await application.browserWindow(page)
  const originalSize = await nativeWindow.evaluate((window) => window.getSize())
  await nativeWindow.evaluate((window) => window.setSize(900, 620))
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBe(0)
  await expect(selector).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('settings-appearance-minimum.png') })
  await nativeWindow.evaluate((window, size) => window.setSize(size[0]!, size[1]!), originalSize)
  await settings.getByRole('button', { name: 'Back to chat', exact: true }).click()

  const projectRoot = join(directory, 'settings-project')
  await mkdir(projectRoot)
  await writeFile(join(projectRoot, 'feature.ts'), 'export const value = 1\n')
  await application.evaluate(({ dialog }, root) => {
    Reflect.set(globalThis, 'settingsOriginalOpenDialog', dialog.showOpenDialog)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
  }, projectRoot)
  try {
    await page.evaluate(() => window.cohort.openProject())
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = Reflect.get(globalThis, 'settingsOriginalOpenDialog')
      Reflect.deleteProperty(globalThis, 'settingsOriginalOpenDialog')
    })
  }
  await openSettings(page, 'repository')
  await expect(settings.getByRole('tab', { name: /^Repository/ })).toBeVisible()
  const panel = settings.locator('.team-panel')
  await panel
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('YAML-backed instructions')
  await panel.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect(panel.locator('.draft-status')).toBeHidden()
  const project = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!
  const repositoryFile = new StoragePaths(join(directory, 'data')).team(project.id)
  expect(project.settingsPath).toBe(repositoryFile)
  const header = settings.locator('.settings-header')
  const showPath = header.getByRole('button', { name: 'Show Repository settings path' })
  await expect(showPath).toHaveAttribute('title', repositoryFile)
  await expect(header.getByRole('button', { name: 'Reload Repository settings' })).toBeEnabled()
  await showPath.click()
  const pathDialog = settings.getByRole('dialog', { name: 'Repository settings path' })
  await expect(pathDialog.locator('code')).toHaveText(repositoryFile)
  await pathDialog.press('Escape')
  await expect(showPath).toBeFocused()
  await expect(settings.getByRole('button', { name: 'Trust Workspace configuration' })).toHaveCount(
    0,
  )
  await expect
    .poll(async () => parse(await readFile(repositoryFile, 'utf8')).team.members[0].prompt)
    .toBe('YAML-backed instructions')
  expect(
    JSON.parse(await readFile(join(directory, 'data', 'workspace.json'), 'utf8')).repositoryIds,
  ).toEqual([project.id])
  await expect(stat(join(projectRoot, '.cohort'))).rejects.toMatchObject({ code: 'ENOENT' })
  await page.screenshot({ path: testInfo.outputPath('settings-team.png') })
  await page.reload()
  await openSettings(page, 'repository')
  await expect(panel.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(
    'YAML-backed instructions',
  )
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await page.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
  const entry = page.getByRole('button', { name: 'Settings', exact: true })
  const bounds = await entry.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.y).toBeGreaterThan((await page.evaluate(() => innerHeight)) / 2)
  await entry.click()
  await expect(settings).toBeVisible()
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(entry).toBeFocused()
  await openSettings(page)
  const savedGlobal = await readFile(globalFile, 'utf8')
  const invalidGlobal = 'version: 1\nappearance: invalid\n'
  await writeFile(globalFile, invalidGlobal)
  await settings.getByRole('button', { name: 'Reload Global settings', exact: true }).click()
  await expect(selector).toBeDisabled()
  await expect(settings.getByRole('alert')).toContainText('appearance:')
  expect(await readFile(globalFile, 'utf8')).toBe(invalidGlobal)
  await writeFile(globalFile, savedGlobal)
  await settings.getByRole('button', { name: 'Reload Global settings', exact: true }).click()
  await expect(selector).toBeEnabled()
  await expect(selector).toHaveValue('light')
  await expect(settings.getByRole('alert')).toHaveCount(0)
})

test('Settings preserves conversation DOM, reading, approvals, Team drafts and non-secret Provider drafts', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.approvals = [
    feedbackApproval('settings-question', {
      kind: 'question',
      title: 'Settings question',
      allowFreeform: true,
    }),
  ]
  state.discussions[0]!.messages = Array.from({ length: 30 }, (_, index) => ({
    id: `settings-message-${index}`,
    role: 'assistant' as const,
    memberId: 'coordinator',
    content: `Reading ${index}. ${'Keep this context. '.repeat(40)}`,
    status: 'complete' as const,
    createdAt: index,
  }))
  const page = await openFeedback(state)
  const draft = page.getByRole('textbox', { name: 'Message', exact: true })
  await draft.fill('Unsent message')
  const answer = page.getByRole('textbox', {
    name: 'Freeform answer Settings question',
    exact: true,
  })
  await answer.fill('Unsubmitted answer')
  const scroll = page.locator('.conversation-scroll')
  await scroll.evaluate((element) => {
    element.scrollTop = 80
    element.setAttribute('data-settings-identity', 'retained')
  })
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
  await expect(page.locator('.conversation-updates')).toContainText('Reading earlier messages')
  await page.keyboard.press('Control+,')
  const settings = page.locator('.settings-page')
  await expect(settings).toBeVisible()
  await expect(draft).toBeHidden()
  await expect(page.locator('.settings-activity')).toContainText('1 pending request')
  const global = settings.getByRole('tab', { name: 'Global', exact: true })
  await global.focus()
  await page.keyboard.press('ArrowRight')
  await expect(settings.getByRole('tab', { name: /^Repository/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await settings
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Unsaved Coordinator draft')
  await openSettings(page, 'global', 'providers')
  const provider = settings.locator('.providers-settings')
  await provider.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await provider
    .getByRole('textbox', { name: 'Connection name (required)', exact: true })
    .fill('Unsaved Provider draft')
  await provider.getByLabel('Secret value', { exact: true }).fill('synthetic-unsaved-key')
  await provider.getByRole('button', { name: 'Show secret values', exact: true }).click()
  await expect(provider.getByLabel('Secret value', { exact: true })).toHaveAttribute('type', 'text')
  await openSettings(page)
  await openSettings(page, 'global', 'providers')
  await expect(
    provider.getByRole('textbox', { name: 'Connection name (required)', exact: true }),
  ).toHaveValue('Unsaved Provider draft')
  await expect(provider.getByLabel('Secret value', { exact: true })).toHaveValue('')
  await expect(provider.getByLabel('Secret value', { exact: true })).toHaveAttribute(
    'type',
    'password',
  )
  await expect(
    provider.getByRole('button', { name: 'Show secret values', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false')
  await openSettings(page, 'repository')
  await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Unsaved Coordinator draft',
  )
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(draft).toHaveValue('Unsent message')
  await expect(answer).toHaveValue('Unsubmitted answer')
  await expect(scroll).toHaveAttribute('data-settings-identity', 'retained')
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
  await setAppearance(page, 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(draft).toHaveValue('Unsent message')
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(80)
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain('synthetic-unsaved-key')
})

test('Provider writes disable navigation until saving settles without losing drafts', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.projects.push({
    ...structuredClone(state.projects[0]!),
    id: 'other',
    name: 'Other project',
  })
  const page = await openFeedback(state)
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep this message')
  const settings = await openSettings(page, 'global', 'providers')
  const provider = settings.locator('.providers-settings')
  await provider.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await provider
    .getByRole('textbox', { name: 'Connection name (required)', exact: true })
    .fill('Pending Provider')
  await provider
    .getByRole('textbox', { name: 'Endpoint (required)', exact: true })
    .fill('https://pending.example.invalid')
  await provider.getByLabel('Secret value', { exact: true }).fill('synthetic-pending-key')
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await provider.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Project', exact: true })).toBeDisabled()
  await expect(
    page.getByRole('button', { name: 'Collapse project navigation', exact: true }),
  ).toBeDisabled()
  await expect(
    page.getByRole('button', { name: 'Workspace tools', exact: true, includeHidden: true }),
  ).toBeHidden()
  await expect(
    settings.getByRole('button', { name: 'Back to workspace', exact: true }),
  ).toBeDisabled()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(
    provider.getByRole('button', { name: 'Edit Pending Provider', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Project', exact: true })).toBeEnabled()
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Keep this message',
  )
})

test('Account checks allow Settings navigation and approval return without losing drafts', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.approvals = [
    feedbackApproval('account-check-question', {
      kind: 'question',
      title: 'Account check question',
      allowFreeform: true,
    }),
  ]
  const page = await openFeedback(state)
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true })
  const answer = page.getByRole('textbox', {
    name: 'Freeform answer Account check question',
    exact: true,
  })
  await message.fill('Keep the conversation draft')
  await answer.fill('Keep the approval answer')
  const settings = await openSettings(page, 'global', 'providers')
  const provider = settings.locator('.providers-settings')
  await provider.getByRole('button', { name: 'New custom connection', exact: true }).click()
  await provider
    .getByRole('textbox', { name: 'Connection name (required)', exact: true })
    .fill('Keep the Provider draft')
  await page.evaluate(() => Reflect.get(window.cohort, 'setAccountCheckBlocked')(true))
  await settings.getByRole('button', { name: 'Check accounts', exact: true }).click()
  await expect(settingsButton).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Project', exact: true })).toBeEnabled()
  await expect(settings.getByRole('button', { name: 'Check accounts', exact: true })).toBeDisabled()
  await expect(settings.getByText('Checking accounts...', { exact: true })).toBeVisible()
  await settings.getByRole('tab', { name: 'Appearance', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await expect(settings.getByRole('button', { name: 'Add Skill', exact: true })).toBeVisible()
  await openSettings(page, 'repository')
  await settings
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Keep the Coordinator draft')
  await openSettings(page, 'global', 'providers')
  await expect(settings.getByRole('button', { name: 'Check accounts', exact: true })).toBeDisabled()
  await expect(
    provider.getByRole('textbox', { name: 'Connection name (required)', exact: true }),
  ).toHaveValue('Keep the Provider draft')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(message).toHaveValue('Keep the conversation draft')
  await openSettings(page, 'global', 'providers')
  await settings.getByRole('button', { name: 'Return to activity', exact: true }).click()
  await expect(settings).toBeHidden()
  await expect(settingsButton).toBeFocused()
  await expect(answer).toHaveValue('Keep the approval answer')
  await answer.click()
  await expect(answer).toBeFocused()
  await page.evaluate(async () => {
    const completed = new Promise<void>((resolve) => {
      const unsubscribe = window.cohort.subscribe(() => {
        unsubscribe()
        resolve()
      })
    })
    Reflect.get(window.cohort, 'setAccountCheckBlocked')(false)
    await completed
  })
  await expect(settings).toBeHidden()
  await expect(answer).toBeFocused()
  await openSettings(page, 'global', 'providers')
  await expect(settings.getByRole('button', { name: 'Check accounts', exact: true })).toBeEnabled()
  await expect(
    provider.getByRole('textbox', { name: 'Connection name (required)', exact: true }),
  ).toHaveValue('Keep the Provider draft')
  await openSettings(page, 'repository')
  await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    'Keep the Coordinator draft',
  )
})

for (const { theme, width } of [
  { theme: 'light', width: 1280 },
  { theme: 'dark', width: 900 },
]) {
  test(`Settings categories restore independent scroll positions in ${theme}`, async ({
    application,
    openFeedback,
  }) => {
    const state = feedbackState()
    state.projects.push({
      ...structuredClone(state.projects[0]!),
      id: 'other',
      name: 'Other project',
      path: 'Q:\\other-project',
    })
    state.settings!.global.plugins = Array.from({ length: 18 }, (_, index) => ({
      plugin: {
        id: `scroll-skill-${index}`,
        type: 'skill',
        name: `Scroll Skill ${index}`,
        directory: `Q:\\Skills\\scroll-skill-${index}`,
        enabled: true,
      },
      source: { type: 'local', location: `Q:\\Skills\\scroll-skill-${index}` },
      addedAt: 1,
    }))
    const page = await openFeedback(state)
    const nativeWindow = await application.browserWindow(page)
    await nativeWindow.evaluate((window, width) => window.setSize(width, 620), width)
    await setAppearance(page, theme)
    const settings = await openSettings(page, 'global', 'providers')
    const globalScroll = settings.locator('[id$="-global-panel"] > .settings-content')
    const repositoryScroll = settings.locator('[id$="-repository-panel"] > .settings-content')
    const providerName = settings.getByRole('textbox', {
      name: 'Connection name (required)',
      exact: true,
    })
    await settings.getByRole('button', { name: 'New custom connection', exact: true }).click()
    await providerName.fill('Retained Provider draft')
    await globalScroll.evaluate((element) => {
      element.setAttribute('data-settings-scroll-owner', 'retained')
      element.scrollTop = 260
    })
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(260)
    await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await expect(
      settings.getByRole('heading', { name: 'Skills & MCP', exact: true }),
    ).toBeInViewport()
    await globalScroll.evaluate((element) => (element.scrollTop = 460))
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(460)
    await settings.getByRole('tab', { name: 'Appearance', exact: true }).click()
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await expect(
      settings.getByRole('heading', { name: 'Appearance', exact: true }),
    ).toBeInViewport()
    await settings.getByRole('tab', { name: 'Providers', exact: true }).click()
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(260)
    await expect(providerName).toHaveValue('Retained Provider draft')
    await expect(globalScroll).toHaveAttribute('data-settings-scroll-owner', 'retained')
    await openSettings(page, 'repository')
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await openTeamSettings(settings)
    const memberName = settings.getByRole('textbox', { name: 'Name', exact: true })
    await memberName.fill('Retained Team draft')
    await memberName.evaluate((element) => element.setAttribute('data-settings-draft', 'retained'))
    await repositoryScroll.evaluate((element) => (element.scrollTop = 140))
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(140)
    await openSettings(page, 'global', 'providers')
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(260)
    await openSettings(page, 'repository')
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(140)
    await expect(memberName).toHaveAttribute('data-settings-draft', 'retained')
    await settings.getByRole('button', { name: 'Edit JSON', exact: true }).click()
    const json = settings.getByRole('textbox', { name: 'Team Definition JSON', exact: true })
    const scrollRepository = (top: number) =>
      repositoryScroll.evaluate(
        (element, position) =>
          new Promise<number>((resolve) => {
            if (element.scrollTop === position) return resolve(position)
            element.addEventListener('scroll', () => resolve(element.scrollTop), { once: true })
            element.scrollTop = position
          }),
        top,
      )
    expect(await scrollRepository(35)).toBe(35)
    await page.evaluate(() => window.cohort.command({ type: 'select-project', projectId: 'other' }))
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await openTeamSettings(settings)
    await memberName.fill('Other Team draft')
    expect(await scrollRepository(220)).toBe(220)
    await page.evaluate(() =>
      window.cohort.command({ type: 'select-project', projectId: 'project' }),
    )
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(35)
    await expect(json).toHaveValue(/"name": "Retained Team draft"/)
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await openSettings(page, 'repository')
    await expect.poll(() => repositoryScroll.evaluate((element) => element.scrollTop)).toBe(35)
    await expect(json).toHaveValue(/"name": "Retained Team draft"/)
    await settings.getByRole('tab', { name: 'Global', exact: true }).click()
    await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
    await expect.poll(() => globalScroll.evaluate((element) => element.scrollTop)).toBe(460)
  })
}
