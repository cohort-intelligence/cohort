import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState } from '../support/feedback'
import {
  chooseRecipient,
  openAgentCreation,
  openAgentSettings,
  openRoster,
  openSettings,
  setAppearance,
} from '../support/settings'
import { mcpPluginSchema } from '../../src/shared/plugin-library'
import { defaultToolSettings } from '../../src/shared/tool-settings'

function creationState() {
  const state = feedbackState()
  state.connection.models = [
    { id: 'initial-model', name: 'Initial model' },
    { id: 'other-model', name: 'Other model' },
  ]
  const team = state.projects[0]!.team
  team.defaults.model = 'initial-model'
  team.plugins = [
    { id: 'team-skill', name: 'Team skill', type: 'skill', enabled: true, directory: 'fixture' },
  ]
  team.defaults.plugins = ['team-skill']
  state.settings!.global.plugins = [
    {
      plugin: {
        id: 'library-skill',
        name: 'Regression skill',
        type: 'skill',
        enabled: true,
        directory: 'fixture-skill',
      },
      source: { type: 'local', location: 'fixture-skill' },
      addedAt: 1,
    },
    {
      plugin: mcpPluginSchema.parse({
        id: 'library-mcp',
        name: 'Issue tracker',
        type: 'mcp',
        enabled: true,
        transport: 'http',
        url: 'https://issues.example.invalid/mcp',
        headerEnvironment: { Authorization: 'COHORT_TEST_MISSING_UI_MCP_TOKEN' },
      }),
      source: { type: 'manual', location: 'fixture-mcp' },
      addedAt: 1,
    },
  ]
  state.pluginChecks = [
    {
      id: 'library-mcp',
      status: 'configuration-required',
      message: 'Configure the required API key.',
      tools: [],
    },
  ]
  return state
}

test('discussion roster edits a member and addresses one message without losing context', async ({
  openFeedback,
}, info) => {
  const state = creationState()
  state.discussions[0]!.messages = [
    {
      id: 'hello',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'I checked the retry policy.',
      status: 'complete',
      createdAt: 1,
    },
    {
      id: 'advice',
      role: 'assistant',
      memberId: 'reviewer',
      content: 'Reuse the request ID.',
      status: 'complete',
      createdAt: 2,
    },
  ]
  const page = await openFeedback(state)
  const capture = async (name: string) => {
    await page.screenshot({ path: info.outputPath(name + '.png') })
  }
  await page.setViewportSize({ width: 1320, height: 840 })
  await setAppearance(page, 'light')
  const box = page.getByRole('textbox', { name: 'Message', exact: true })
  await box.fill('Please verify ')
  await expect(page.locator('.sidebar .agent-item')).toHaveCount(0)
  await page.getByRole('button', { name: /^Project Team \(/ }).click()
  await expect(page.getByRole('tab', { name: 'Reviewer' })).toBeVisible()
  await capture('01-team')
  await page.getByRole('tab', { name: 'Reviewer' }).click()
  const sheet = page.getByRole('dialog', { name: 'Member details: Reviewer' })
  await expect(sheet).toContainText('Harness:')
  await sheet
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('Review retry handling and point out missing tests.', { timeout: 5000 })
  await capture('02-edit')
  await sheet.getByText('Skills & MCP · Add from library').click()
  await sheet.getByRole('checkbox', { name: 'Use Regression skill' }).check()
  await sheet.getByRole('checkbox', { name: 'Use Issue tracker' }).check()
  await capture('03-library')
  await sheet.getByRole('button', { name: 'Save Agent' }).click()
  await expect(sheet).toBeHidden()
  const updated = await page.evaluate(() => window.cohort.bootstrap())
  expect(updated.projects[0]!.team.members.find((m) => m.id === 'reviewer')).toMatchObject({
    prompt: 'Review retry handling and point out missing tests.',
    plugins: expect.arrayContaining(['library-skill', 'library-mcp']),
  })
  await expect(box).toHaveValue('Please verify ')
  await box.press('End')
  await box.pressSequentially('@rev')
  await expect(page.getByRole('option', { name: /Reviewer/ })).toBeVisible()
  await capture('04-mention')
  await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(box).toHaveValue('Please verify @rev')
  await box.press('Enter')
  await expect(box).toHaveValue('Please verify ')
  await expect(page.locator('.composer-recipient')).toHaveText('To: Reviewer')
  await expect(page.locator('.conversation')).toContainText('I checked the retry policy.')
  await box.press('Enter')
  await expect(page.locator('.composer-recipient')).toHaveText('To: Coordinator')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toContainEqual(
    expect.objectContaining({ type: 'send', memberId: 'reviewer' }),
  )
  await setAppearance(page, 'dark')
  await page.setViewportSize({ width: 840, height: 720 })
  await page.getByRole('button', { name: 'Reply to Reviewer' }).click()
  await expect(page.locator('.composer-recipient')).toHaveText('To: Reviewer')
  await page.getByRole('button', { name: 'View Reviewer profile' }).click()
  await expect(sheet).toContainText('Regression skill')
  await expect(sheet).toContainText('Issue tracker')
  await capture('05-member-dark')
  await expect(sheet.getByRole('button', { name: /Manage Team|Remove Agent/ })).toHaveCount(0)
  const instructions = sheet.getByRole('textbox', { name: 'Instructions', exact: true })
  await instructions.fill('Retain this draft while asking.')
  await sheet.getByRole('button', { name: '@ Ask' }).click()
  await expect(page.locator('.reply-quote')).toContainText('Reuse the request ID.')
  await capture('06-quote')
  await box.fill('Why?')
  await box.press('Enter')
  await expect(page.locator('.reply-quote')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toContainEqual(
    expect.objectContaining({
      memberId: 'reviewer',
      content: expect.stringContaining('> Reuse the request ID.\n\nWhy?'),
    }),
  )
  await page.getByRole('button', { name: 'Quote last reply from Reviewer' }).click()
  await expect(page.locator('.reply-quote')).toContainText('Reuse the request ID.')
  await page.getByRole('button', { name: 'Remove quote' }).click()
  await expect(page.locator('.reply-quote')).toHaveCount(0)
  await page.getByRole('button', { name: 'View Reviewer profile' }).click()
  await expect(instructions).toHaveValue('Retain this draft while asking.')
  await sheet.press('Escape')
  const roster = await openRoster(page)
  await roster.getByRole('button', { name: 'Agent actions for Reviewer' }).click()
  await page.getByRole('menuitem', { name: 'Remove Agent' }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'View Reviewer profile' }).click()
  await expect(instructions).toHaveValue('Retain this draft while asking.')
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
  await openRoster(page)
  await roster.getByRole('button', { name: 'Agent actions for Reviewer' }).click()
  await page.getByRole('menuitem', { name: 'Remove Agent' }).click()
  await capture('06-remove')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Project Team (1)' })).toBeVisible()
  await expect(page.locator('.conversation')).toContainText('Reuse the request ID.')
})

test('quick creation preserves failed drafts, prevents duplicate submissions and creates only the selected Agent', async ({
  openFeedback,
}) => {
  const state = creationState()
  const page = await openFeedback(state)
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Retain the Coordinator conversation draft.')
  await message.evaluate((element) => element.setAttribute('data-retained', 'yes'))
  await openAgentCreation(page)
  const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
  const name = dialog.getByRole('textbox', { name: 'Name (required)', exact: true })
  const instructions = dialog.getByRole('textbox', { name: 'Instructions (required)', exact: true })
  await expect(name).toBeFocused()
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  await name.fill('QA specialist')
  await instructions.fill('Review regressions and report focused checks.')
  await expect(
    dialog.getByRole('checkbox', { name: 'Use Team skill', exact: true }),
  ).not.toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Use Regression skill', exact: true }).check()
  await dialog.getByRole('searchbox', { name: 'Search capabilities', exact: true }).fill('Issue')
  await expect(
    dialog.getByRole('checkbox', { name: 'Use Regression skill', exact: true }),
  ).toHaveCount(0)
  const tracker = dialog.getByRole('checkbox', { name: 'Use Issue tracker', exact: true })
  await expect(tracker).toHaveAccessibleDescription('MCP / Global library / Needs configuration')
  await tracker.check()
  await dialog.getByRole('searchbox', { name: 'Search capabilities', exact: true }).fill('')
  await expect(
    dialog.getByRole('checkbox', { name: 'Use Regression skill', exact: true }),
  ).toBeChecked()
  await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
  const shell = dialog.getByRole('checkbox', { name: 'Use shell tools', exact: true })
  await shell.uncheck()
  await shell.check()
  await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')('Fixture disk rejected'))
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText(/Fixture disk rejected/)
  await expect(name).toHaveValue('QA specialist')
  await expect(instructions).toHaveValue('Review regressions and report focused checks.')
  await expect(
    dialog.getByRole('checkbox', { name: 'Use Issue tracker', exact: true }),
  ).toBeChecked()
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    state.projects[0]!.team,
  )
  await page.evaluate(() => {
    Reflect.get(window.cohort, 'setSaveError')(null)
    Reflect.get(window.cohort, 'setSaveBlocked')(true)
  })
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Creating...', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(page.locator('textarea[data-retained="yes"]')).toHaveCount(1)
  await expect(page.getByRole('tab', { name: 'QA specialist', exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(dialog).toBeHidden()
  await expect(page.locator('.composer-recipient')).toHaveText('To: Coordinator')
  await expect(message).toHaveValue('Retain the Coordinator conversation draft.')
  await page.getByRole('button', { name: 'Ask QA specialist', exact: true }).click()
  await expect(page.locator('.composer-recipient')).toHaveText('To: QA specialist')
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members.at(-1)).toMatchObject({
    settingsMode: 'explicit',
    provider: { type: 'copilot' },
    model: 'initial-model',
    plugins: ['library-skill', 'library-mcp'],
    tools: {
      builtins: state.projects[0]!.team.tools?.builtins ?? defaultToolSettings().builtins,
    },
  })
  expect(saved.projects[0]!.team.members.slice(0, -1)).toEqual(state.projects[0]!.team.members)
  expect(saved.discussions).toEqual(state.discussions)
  expect(saved.agentRuns).toEqual([])
  const commands = await page.evaluate(() => Reflect.get(window.cohort, 'commands')())
  expect(commands).toHaveLength(2)
  expect(commands.every((command: { type: string }) => command.type === 'create-agent')).toBe(true)
  expect(commands[0].agent.id).toBe(commands[1].agent.id)
  await chooseRecipient(page, 'Coordinator')
  await expect(message).toHaveValue('Retain the Coordinator conversation draft.')
  await page.reload()
  await expect((await openRoster(page)).getByRole('tab', { name: 'QA specialist' })).toBeVisible()
})

test('Team management uses the same creation flow without submitting or replacing its JSON draft', async ({
  openFeedback,
}) => {
  const state = creationState()
  const page = await openFeedback(state)
  await openSettings(page, 'repository')
  await page.getByRole('button', { name: 'Edit JSON', exact: true }).click()
  const json = page.getByRole('textbox', { name: 'Team Definition JSON', exact: true })
  const unsavedTeam = structuredClone(state.projects[0]!.team)
  unsavedTeam.members[0]!.prompt = 'Unsaved Coordinator draft'
  const unsaved = JSON.stringify(unsavedTeam, null, 2)
  await json.fill(unsaved)
  await page.getByRole('button', { name: 'New Agent', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
  await dialog.getByRole('textbox', { name: 'Name (required)', exact: true }).fill('UI reviewer')
  await dialog
    .getByRole('textbox', { name: 'Instructions (required)', exact: true })
    .fill('Review the scoped work.')
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Agent Team', exact: true })).toBeVisible()
  await expect(json).toHaveValue(unsaved)
  await expect(page.getByRole('status').filter({ hasText: 'Created UI reviewer.' })).toContainText(
    'Your unsaved Team draft is unchanged',
  )
  await expect(page.getByRole('button', { name: 'Save Team', exact: true })).toBeDisabled()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]!.prompt).toBe(
    state.projects[0]!.team.members[0]!.prompt,
  )
  expect(saved.projects[0]!.team.members.at(-1)!.name).toBe('UI reviewer')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    expect.objectContaining({ type: 'create-agent' }),
  ])
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await expect((await openRoster(page)).getByRole('tab', { name: 'UI reviewer' })).toBeVisible()
})

test('the MCP menu searches the complete library and assigns only the selected Agent', async ({
  openFeedback,
}) => {
  const state = creationState()
  const page = await openFeedback(state)
  await chooseRecipient(page, 'Reviewer')
  const settings = await openAgentSettings(page, 'Reviewer', 'Tools')
  const tools = settings.getByRole('tabpanel', { name: 'Tools', exact: true })
  await tools.getByRole('searchbox', { name: 'Search tool services', exact: true }).fill('tracker')
  await expect(tools.locator('.agent-capability-scope')).toHaveText('0 selected')
  await expect(page.locator('.composer-recipient')).toHaveText('To: Reviewer')
  const tracker = settings.getByRole('checkbox', { name: 'Use Issue tracker', exact: true })
  await expect(tracker).toHaveAccessibleDescription('MCP / Global library / Needs configuration')
  await tracker.check()
  await expect(tracker).toBeChecked()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]).toEqual(state.projects[0]!.team.members[0])
  expect(saved.projects[0]!.team.members[1]!.plugins).toEqual(['library-mcp'])
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    {
      type: 'use-library-plugin',
      id: 'library-mcp',
      target: { projectId: 'project', memberId: 'reviewer' },
    },
  ])
  await page.keyboard.press('Escape')
  await page.reload()
  await openAgentSettings(page, 'Reviewer', 'Tools')
  await expect(
    settings.getByRole('checkbox', { name: 'Use Issue tracker', exact: true }),
  ).toBeChecked()
})

test('Provider setup can be opened and returned from without losing the new Agent draft', async ({
  openFeedback,
}) => {
  const page = await openFeedback(creationState())
  await openAgentCreation(page)
  const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
  await dialog
    .getByRole('textbox', { name: 'Name (required)', exact: true })
    .fill('Codex specialist')
  await dialog
    .getByRole('textbox', { name: 'Instructions (required)', exact: true })
    .fill('Keep this configuration during account setup.')
  await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
  await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('codex')
  await dialog.getByRole('button', { name: 'Connect Provider', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Providers', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Name (required)', exact: true })).toHaveValue(
    'Codex specialist',
  )
  await expect(
    dialog.getByRole('textbox', { name: 'Instructions (required)', exact: true }),
  ).toHaveValue('Keep this configuration during account setup.')
  await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
  await expect(dialog.getByRole('combobox', { name: 'Provider', exact: true })).toHaveValue('codex')
  await expect(dialog.locator('header').getByRole('button')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(
    (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members,
  ).toHaveLength(2)
})

test('chat header keeps the roster and Tools without a standalone New Agent button', async ({
  openFeedback,
}, testInfo) => {
  const state = creationState()
  const members = state.projects[0]!.team.members
  members.push(
    { ...members[1]!, id: 'designer', name: 'Designer' },
    { ...members[1]!, id: 'developer', name: 'Developer' },
  )
  const page = await openFeedback(state)
  const header = page.locator('.workspace-header .header-actions')
  const trigger = header.getByRole('button', { name: 'Project Team (4)', exact: true })
  for (const [theme, width] of [
    ['light', 1320],
    ['light', 900],
    ['dark', 540],
  ] as const) {
    await page.setViewportSize({ width, height: 620 })
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(
      header.getByRole('button', { name: 'New Agent', exact: true, includeHidden: true }),
    ).toHaveCount(0)
    await expect(trigger).toBeVisible()
    await expect(header.getByRole('button', { name: 'Workspace tools', exact: true })).toBeVisible()
    if (width === 1320) await expect(trigger.getByText('+1', { exact: true })).toBeVisible()
    const capture = (step: string) =>
      page.screenshot({ path: testInfo.outputPath(`${step}-${theme}-${width}.png`), scale: 'css' })
    await capture('01-chat-header')
    await trigger.press('Enter')
    const roster = page.getByRole('dialog', { name: 'Project Team', exact: true })
    const add = roster.getByRole('button', { name: 'Add team member', exact: true })
    await expect(add).toBeVisible()
    await capture('02-team-roster')
    await add.press('Enter')
    await expect(roster).toBeHidden()
    const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
    await expect(dialog.locator('header').getByRole('button')).toHaveCount(0)
    await dialog
      .getByRole('textbox', { name: 'Name (required)', exact: true })
      .fill('Unsubmitted Agent')
    await dialog
      .getByRole('textbox', { name: 'Instructions (required)', exact: true })
      .fill('Discard immediately on Escape or Cancel.')
    await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
    await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('codex')
    await expect(
      dialog.getByRole('checkbox', { name: 'Use Regression skill', exact: true }),
    ).toBeEnabled()
    await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('copilot')
    const shell = dialog.getByRole('checkbox', { name: 'Use shell tools', exact: true })
    await shell.uncheck()
    await shell.check()
    await dialog.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
    const bounds = await dialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.width).toBeLessThanOrEqual(width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(620)
    await expect(dialog.getByRole('button', { name: 'Create Agent', exact: true })).toBeInViewport()
    await dialog.locator('.agent-create-body').evaluate((element) => {
      element.scrollTop = 0
    })
    await capture('03-new-agent')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  }
  const commands = await page.evaluate(() => Reflect.get(window.cohort, 'commands')())
  expect(commands.some((command: { type: string }) => command.type === 'create-agent')).toBe(false)
})
