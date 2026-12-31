import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState, updateFeedback } from '../support/feedback'
import { teamSchema, type Plugin } from '../../src/shared/contracts'
import type { ProviderProfile } from '../../src/shared/model-provider'
import { effectivePluginIds } from '../../src/shared/agent-settings'
import {
  openAgentSettings,
  openSettings,
  openTeamSettings,
  setAppearance,
} from '../support/settings'

const vendor: ProviderProfile = {
  id: 'vendor',
  name: 'Vendor connection',
  provider: { type: 'openai', baseUrl: 'https://models.example.invalid/v1', wireApi: 'responses' },
  environmentNames: [],
}
const vendorRef = { type: 'profile', id: vendor.id } as const

function settingsState() {
  const state = feedbackState()
  state.agentRuns = []
  state.providers = [vendor]
  state.connection.models = [
    {
      id: 'reasoning-model',
      name: 'Reasoning model',
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['none', 'low', 'high'],
    },
    { id: 'other-model', name: 'Other model', supportsReasoningEffort: false },
  ]
  const team = state.projects[0]!.team
  team.plugins = [
    { id: 'shared', name: 'Shared skill', type: 'skill', directory: 'shared', enabled: true },
    { id: 'extra', name: 'Extra skill', type: 'skill', directory: 'extra', enabled: true },
  ]
  team.defaults.plugins = ['shared']
  team.tools = {
    builtins: ['filesystem', 'shell'],
    permissions: { 'filesystem/write_file': 'deny' },
  }
  state.toolCatalog = [
    { id: 'app/project_diff', name: 'project_diff', provider: 'cohort', defaultPermission: 'auto' },
    {
      id: 'filesystem/write_file',
      name: 'write_file',
      provider: 'Filesystem',
      defaultPermission: 'ask',
    },
  ]
  return state
}

function bulkCapabilityState() {
  const state = settingsState()
  const team = state.projects[0]!.team
  const mcp = (id: string, name: string): Plugin => ({
    id,
    name,
    enabled: true,
    type: 'mcp',
    transport: 'http',
    url: `https://${id}.example.invalid/mcp`,
    command: '',
    args: [],
    environment: [],
  })
  const conflict: Plugin = {
    id: 'conflict',
    name: 'Docs conflict',
    type: 'skill',
    directory: 'conflict',
    enabled: true,
  }
  team.plugins.push(mcp('team-docs', 'Docs project MCP'), conflict)
  team.members[0]!.excludedPlugins = ['shared']
  const library: Plugin[] = [
    { id: 'docs-skill', name: 'Docs writer', type: 'skill', directory: 'docs', enabled: true },
    { id: 'broken', name: 'Docs broken', type: 'skill', directory: 'broken', enabled: true },
    { id: 'disabled', name: 'Docs disabled', type: 'skill', directory: 'disabled', enabled: false },
    { ...conflict, directory: 'library-conflict' },
    mcp('library-docs', 'Docs library MCP'),
    mcp('other-mcp', 'Other MCP'),
  ]
  state.settings!.global.plugins.push(
    ...library.map((plugin) => ({
      plugin,
      source: { type: 'local' as const, location: plugin.id },
      addedAt: 1,
    })),
  )
  state.pluginChecks = [
    { id: 'broken', status: 'missing-dependency', message: 'Missing local files.', tools: [] },
    {
      id: 'library-docs',
      status: 'configuration-required',
      message: 'Unconfigured service.',
      tools: [],
    },
  ]
  return state
}

test('New Agent bulk actions preserve hidden selections and skip unavailable capabilities', async ({
  openFeedback,
}) => {
  const page = await openFeedback(bulkCapabilityState())
  await page.getByRole('button', { name: 'New Agent', exact: true }).click()
  const picker = page.getByRole('dialog').getByRole('group', { name: 'Skills and MCP' })
  const button = (name: string) => picker.getByRole('button', { name, exact: true })
  const search = picker.getByRole('searchbox')
  const show = picker.getByRole('combobox')
  await button('Select all').click()
  for (const name of ['Docs disabled', 'Docs conflict', 'Docs broken'])
    await expect(picker.getByRole('checkbox', { name: `Use ${name}` })).not.toBeChecked()
  await show.selectOption('mcp')
  await search.fill('DOCS')
  await button('Clear matching').press('Enter')
  await expect(button('Clear matching')).toBeFocused()
  await button('Selected only').click()
  await expect(picker.getByText('No matching capabilities.')).toBeVisible()
  await search.fill('')
  await expect(picker.getByRole('checkbox')).toHaveCount(1)
  await expect(picker.getByRole('checkbox', { name: 'Use Other MCP' })).toBeChecked()
  await show.selectOption('skill')
  await expect(picker.getByRole('checkbox', { name: 'Use Docs writer' })).toBeChecked()
  await button('Selected only').click()
  await show.selectOption('all')
  await button('Clear all').click()
  await expect(picker.getByRole('status')).toHaveText('0 selected')
  await search.fill('writer')
  await button('Select all matching').click()
  await expect(picker.getByRole('status')).toHaveText('1 selected')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
})

test('Select all respects search, type and eligibility in the Settings draft until Save Team', async ({
  openFeedback,
}, testInfo) => {
  const state = bulkCapabilityState()
  const team = state.projects[0]!.team
  const page = await openFeedback(state)
  await setAppearance(page, 'light')
  const settings = await openSettings(page, 'repository')
  await settings.getByRole('button', { name: 'Reviewer', exact: true }).click()
  const editor = settings.locator('.team-agent-editor')
  await editor
    .locator('summary')
    .filter({ hasText: /^Capabilities/ })
    .click()
  const picker = editor.getByRole('group', { name: 'Skills and MCP', exact: true })
  const search = picker.getByRole('searchbox', { name: 'Search capabilities', exact: true })
  const show = picker.getByRole('combobox', { name: 'Show', exact: true })
  const select = picker.getByRole('button', { name: 'Select all matching', exact: true })

  await search.fill('docs')
  await show.selectOption('skill')
  for (const name of ['Docs broken', 'Docs conflict', 'Docs disabled']) {
    const option = picker.getByRole('checkbox', { name: `Use ${name}`, exact: true })
    await expect(option).toBeDisabled()
    await expect(option).not.toBeChecked()
  }
  await select.press('Enter')
  await expect(select).toBeFocused()
  await expect(select).toBeDisabled()
  await expect(picker.getByRole('checkbox', { name: 'Use Docs writer', exact: true })).toBeChecked()
  await expect(picker.getByRole('checkbox')).toHaveCount(4)

  await show.selectOption('mcp')
  const libraryMcp = picker.getByRole('checkbox', { name: 'Use Docs library MCP', exact: true })
  await expect(libraryMcp).toHaveAccessibleDescription('MCP / Global library / Needs configuration')
  await expect(libraryMcp).not.toBeChecked()
  await expect(select).toBeEnabled()
  await picker.screenshot({
    path: testInfo.outputPath('settings-select-all-mcp.png'),
    scale: 'css',
  })
  await select.click()
  await expect(libraryMcp).toBeChecked()
  await expect(
    picker.getByRole('checkbox', { name: 'Use Docs project MCP', exact: true }),
  ).toBeChecked()
  await expect(select).toBeDisabled()
  await search.fill('')
  await expect(
    picker.getByRole('checkbox', { name: 'Use Other MCP', exact: true }),
  ).not.toBeChecked()
  await expect(picker.getByRole('status')).toHaveText('4 selected')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(team)

  await settings.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[1]!
          .plugins,
    )
    .toEqual(['docs-skill', 'library-docs', 'team-docs'])
  const saved = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
  expect(saved.members[0]).toEqual(team.members[0])
  expect(saved.defaults).toEqual(team.defaults)
  expect(saved.tools).toEqual(team.tools)
})

test('chat shows Select all on open and saves unfiltered or matching batches for one Agent', async ({
  openFeedback,
}, testInfo) => {
  const state = bulkCapabilityState()
  const team = state.projects[0]!.team
  const page = await openFeedback(state)
  await page.setViewportSize({ width: 760, height: 620 })
  await setAppearance(page, 'dark')
  const savedTeam = async () =>
    (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
  const commands = () => page.evaluate(() => Reflect.get(window.cohort, 'commands')())
  const settings = await openAgentSettings(page, 'Coordinator', 'Skills')
  const skills = settings.getByRole('tabpanel', { name: 'Skills', exact: true })
  const search = skills.getByRole('searchbox', { name: 'Search Skills', exact: true })
  const selectSkills = skills.getByRole('button', { name: 'Select all', exact: true })
  const selectMatchingSkills = skills.getByRole('button', {
    name: 'Select all matching',
    exact: true,
  })
  const writer = skills.getByRole('checkbox', { name: 'Use Docs writer', exact: true })
  const shared = skills.getByRole('checkbox', { name: 'Use Shared skill', exact: true })
  await expect(writer).not.toBeChecked()
  await expect(shared).not.toBeChecked()
  await expect(selectSkills).toBeInViewport()
  await expect(selectSkills).toBeEnabled()
  await expect(selectSkills).toHaveAccessibleDescription(
    'Includes eligible items from the Team and the global library.',
  )
  await page.screenshot({ path: testInfo.outputPath('01-skills-open.png'), scale: 'css' })

  await search.fill('no matching skill')
  await expect(skills.getByText('No matching capabilities.', { exact: true })).toBeVisible()
  await expect(selectMatchingSkills).toBeDisabled()
  await search.fill('writer')
  await expect(writer).not.toBeChecked()
  await expect(skills.getByRole('checkbox')).toHaveCount(1)
  await expect(selectMatchingSkills).toBeEnabled()
  await search.fill('')
  await expect(writer).not.toBeChecked()
  expect(await savedTeam()).toEqual(team)

  await page.evaluate(() => {
    Reflect.get(window.cohort, 'setSaveBlocked')(true)
    Reflect.get(window.cohort, 'setSaveError')('Fixture bulk save rejected')
  })
  await selectSkills.click()
  await expect(skills.locator('.agent-options')).toHaveAttribute('aria-busy', 'true')
  await expect(writer).toBeChecked()
  await expect(shared).toBeChecked()
  await expect(selectSkills).toBeDisabled()
  expect(await savedTeam()).toEqual(team)
  await page.screenshot({ path: testInfo.outputPath('skills-save-pending.png'), scale: 'css' })
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(skills.getByRole('alert')).toContainText('Capability choices were not saved')
  await expect(writer).not.toBeChecked()
  await expect(shared).not.toBeChecked()
  await expect(selectSkills).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('skills-save-retry.png'), scale: 'css' })

  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')(null))
  await selectSkills.click()
  await expect(skills.locator('.agent-options')).toHaveAttribute('aria-busy', 'false')
  await expect(writer).toBeChecked()
  await expect(shared).toBeChecked()
  await expect(selectSkills).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('02-skills-selected.png'), scale: 'css' })

  expect((await savedTeam()).members[0]).toMatchObject({
    plugins: ['docs-skill', 'extra'],
    excludedPlugins: [],
  })
  await search.fill('s')
  for (const name of ['Docs conflict', 'Docs broken', 'Docs disabled'])
    await expect(
      skills.getByRole('checkbox', { name: `Use ${name}`, exact: true }),
    ).not.toBeChecked()
  await expect(selectMatchingSkills).toBeDisabled()
  await search.fill('')

  await openAgentSettings(page, 'Coordinator', 'Tools')
  const tools = settings.getByRole('tabpanel', { name: 'Tools', exact: true })
  const selectTools = tools.getByRole('button', { name: 'Select all', exact: true })
  await expect(selectTools).toBeInViewport()
  await expect(selectTools).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('03-tools-open.png'), scale: 'css' })

  const toolSearch = tools.getByRole('searchbox', { name: 'Search tool services', exact: true })
  await toolSearch.fill('docs')
  const selectMcp = tools.getByRole('button', { name: 'Select all matching', exact: true })
  await expect(selectMcp).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('04-tools-filtered.png'), scale: 'css' })
  await toolSearch.press('Shift+Tab')
  await expect(selectMcp).toBeFocused()
  await selectMcp.press('Enter')
  await expect(tools.locator('.agent-options')).toHaveAttribute('aria-busy', 'false')
  await expect(
    tools.getByRole('checkbox', { name: 'Use Docs library MCP', exact: true }),
  ).toBeChecked()
  await expect(
    tools.getByRole('checkbox', { name: 'Use Docs project MCP', exact: true }),
  ).toBeChecked()
  await expect(selectMcp).toBeDisabled()
  await expect(tools.getByRole('checkbox', { name: 'Use shell tools', exact: true })).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('05-tools-selected.png'), scale: 'css' })
  await toolSearch.fill('')
  await expect(selectTools).toBeEnabled()
  await expect(
    tools.getByRole('checkbox', { name: 'Use Other MCP', exact: true }),
  ).not.toBeChecked()

  const saved = await savedTeam()
  expect(saved.members[0]!.plugins).toEqual(['docs-skill', 'extra', 'library-docs', 'team-docs'])
  expect(saved.members[0]!.tools).toEqual(team.members[0]!.tools)
  expect(saved.members[1]).toEqual(team.members[1])
  expect(saved.defaults).toEqual(team.defaults)
  expect(saved.tools).toEqual(team.tools)
  const target = { projectId: state.projects[0]!.id, memberId: team.members[0]!.id }
  const skillsCommand = {
    type: 'use-agent-plugins',
    ids: ['docs-skill', 'extra', 'shared'],
    target,
  }
  expect(
    (await commands()).filter((command: { type: string }) => command.type !== 'save-appearance'),
  ).toEqual([
    skillsCommand,
    skillsCommand,
    { type: 'use-agent-plugins', ids: ['library-docs', 'team-docs'], target },
  ])
})

test('chat Tools keeps the disclosure and discovered tools inside the selected MCP card', async ({
  openFeedback,
}, testInfo) => {
  const state = bulkCapabilityState()
  const team = state.projects[0]!.team
  const docs = team.plugins.find((plugin) => plugin.id === 'team-docs')!
  team.plugins.push({ ...docs, id: 'mcp-backup', name: 'Backup MCP' })
  team.members[0]!.plugins = ['team-docs', 'mcp-backup']
  team.tools!.permissions['docs-tool/read'] = 'deny'
  state.toolCatalog!.push(
    ...[
      ['team-docs', 'docs-tool/read'],
      ['team-docs', 'docs-tool/search'],
      ['mcp-backup', 'backup-tool/search'],
      ...Array.from({ length: 40 }, (_, index) => ['other-mcp', `other-tool/tool_${index}`]),
    ].map(([mcpPluginId, id]) => ({
      id: id!,
      name: id!,
      provider: 'Identical discovered provider label',
      defaultPermission: 'ask' as const,
      mcpPluginId,
    })),
  )

  const page = await openFeedback(state)
  await page.setViewportSize({ width: 760, height: 680 })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const tools = settings.getByRole('tabpanel', { name: 'Tools', exact: true })
  const docsService = page.getByRole('checkbox', { name: 'Use Docs project MCP', exact: true })
  const backupService = page.getByRole('checkbox', { name: 'Use Backup MCP', exact: true })
  const cards = tools.locator('.agent-capability-item')
  const docsCard = cards.filter({ has: docsService })
  const backupCard = cards.filter({ has: backupService })
  const docsSummary = docsCard.getByLabel('Docs project MCP: 2 tools', { exact: true })
  const backupSummary = backupCard.getByLabel('Backup MCP: 1 tool', { exact: true })
  const read = docsCard.getByRole('checkbox', { name: 'Use tool docs-tool/read', exact: true })
  const search = docsCard.getByRole('checkbox', { name: 'Use tool docs-tool/search', exact: true })
  const backup = backupCard.getByRole('checkbox', {
    name: 'Use tool backup-tool/search',
    exact: true,
  })
  const transparent = 'rgba(0, 0, 0, 0)'

  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    await openAgentSettings(page, 'Coordinator', 'Tools')
    await expect(docsCard).not.toHaveCSS('background-color', transparent)
    await expect(docsSummary).toBeVisible()
    await expect(backupSummary).toBeVisible()
    const { above, below } = await docsSummary.evaluate((summary) => {
      const details = summary.parentElement!
      const status = details.parentElement!.querySelector('.agent-capability-description > .muted')!
      const divider = details.getBoundingClientRect().top
      const count = document.createRange()
      count.selectNodeContents(summary)
      return {
        above: divider - status.getBoundingClientRect().bottom,
        below: count.getBoundingClientRect().top - divider - details.clientTop,
      }
    })
    expect(Math.min(above, below), 'space on both sides of the divider').toBeGreaterThanOrEqual(7)
    expect(above, 'more space above the divider than below').toBeGreaterThan(below)
    await expect(read).toBeHidden()
    await expect(search).toBeHidden()
    await expect(backup).toBeHidden()
    await settings.screenshot({
      path: testInfo.outputPath(`chat-mcp-${theme}-collapsed.png`),
      scale: 'css',
    })

    await docsSummary.click()
    await expect(read).toBeDisabled()
    await expect(search).toBeVisible()
    await expect(backup).toBeHidden()
    await expect(docsCard).not.toHaveCSS('background-color', transparent)
    await docsCard.scrollIntoViewIfNeeded()
    await expect(docsCard).toBeInViewport({ ratio: 1 })
    await settings.screenshot({
      path: testInfo.outputPath(`chat-mcp-${theme}-expanded.png`),
      scale: 'css',
    })
    await docsSummary.press('Space')
    await expect(docsSummary).toBeFocused()
    await expect(search).toBeHidden()
  }
  await docsSummary.press('Enter')
  await expect(search).toBeVisible()
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(docsCard).toHaveCSS('outline-style', 'solid')
  await page.emulateMedia({ forcedColors: null })

  await expect(
    tools.getByRole('checkbox', { name: 'Use Other MCP', exact: true }),
  ).not.toBeChecked()
  await expect(tools.getByRole('checkbox', { name: /^Use tool other-tool\// })).toHaveCount(0)
  await openAgentSettings(page, 'Coordinator', 'Skills')
  await openAgentSettings(page, 'Coordinator', 'Tools')
  await expect(search).toBeVisible()
  const commands = () => page.evaluate(() => Reflect.get(window.cohort, 'commands')())
  expect(
    (await commands()).filter((command: { type: string }) => command.type !== 'save-appearance'),
  ).toEqual([])

  await search.uncheck()
  await expect(search).toBeEnabled()
  await expect(search).not.toBeChecked()
  await expect(docsCard).not.toHaveCSS('background-color', transparent)
  await expect(settings).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  const saved = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
  expect(saved).toEqual({
    ...team,
    members: [{ ...team.members[0], tools: { disabled: ['docs-tool/search'] } }, team.members[1]],
  })

  await backupSummary.press('Space')
  await expect(backup).toBeChecked()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await backupService.click()
  await expect(backupService).not.toBeChecked()
  await expect(backup).toBeChecked()
  await expect(backupCard).toHaveCSS('background-color', transparent)
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(backupService).not.toBeChecked()
  await expect(backup).toHaveCount(0)
})

test('Select all assigns more than 30 eligible Skills without a Team slot limit', async ({
  openFeedback,
}, info) => {
  const state = bulkCapabilityState()
  const additional = Array.from(
    { length: 34 },
    (_, index): Plugin => ({
      id: `release-${index}`,
      name: `Release Skill ${String(index + 1).padStart(2, '0')}`,
      directory: `release-${index}`,
      type: 'skill',
      enabled: true,
    }),
  )
  state.settings!.global.plugins.push(
    ...additional.map((plugin) => ({
      plugin,
      source: { type: 'local' as const, location: plugin.id },
      addedAt: 1,
    })),
  )
  const page = await openFeedback(state)
  await setAppearance(page, 'light')
  const skills = await openAgentSettings(page, 'Coordinator', 'Skills')
  const selectAll = skills.getByRole('button', { name: 'Select all', exact: true })
  await expect(selectAll).toBeEnabled()
  await page.screenshot({ path: info.outputPath('01-select-all-large-list.png'), scale: 'css' })
  await selectAll.press('Enter')
  await expect(skills.getByRole('status')).toHaveText('37 selected')
  await expect(selectAll).toBeDisabled()
  const team = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
  expect(effectivePluginIds(team, team.members[0]!)).toEqual(
    new Set(['shared', 'extra', 'docs-skill', ...additional.map(({ id }) => id)]),
  )
  expect(team.plugins).toHaveLength(39)
  await page.screenshot({ path: info.outputPath('02-selected-37-skills.png'), scale: 'css' })
})

test('the Team editor assigns a library-only Skill to one Agent without deleting resources on deselection', async ({
  openFeedback,
}) => {
  const state = settingsState()
  const project = state.projects[0]!
  const team = teamSchema.parse(project.team)
  project.team = team
  const library = state.settings!.global.plugins
  const skill = {
    id: 'release',
    name: 'Release checklist',
    type: 'skill',
    directory: 'release',
    enabled: true,
  } as const
  library.push({ plugin: skill, source: { type: 'local', location: 'release' }, addedAt: 1 })
  const page = await openFeedback(state)
  const saved = () => page.evaluate(() => window.cohort.bootstrap())
  await page.getByRole('button', { name: 'Manage Project Team', exact: true }).click()
  const settings = page.locator('.settings-page')
  const editor = settings.locator('.team-agent-editor')
  await settings.getByRole('button', { name: 'Reviewer', exact: true }).click()
  await editor
    .locator('summary')
    .filter({ hasText: /^Capabilities/ })
    .click()
  await expect(editor.getByText('Edit Plugin definitions', { exact: true })).toHaveCount(0)
  await expect(
    editor.getByText(/selected for Reviewer\. Choose Save Team to apply\./),
  ).toBeVisible()
  const search = editor.getByRole('searchbox', { name: 'Search capabilities', exact: true })
  await search.fill('release')
  await expect(editor.getByRole('checkbox', { name: 'Use Shared skill', exact: true })).toHaveCount(
    0,
  )
  const choice = editor.getByRole('checkbox', { name: 'Use Release checklist', exact: true })
  await expect(choice).toHaveAccessibleDescription('Skill / Global library')
  await choice.check()
  expect((await saved()).projects[0]!.team).toEqual(team)
  await editor.getByRole('button', { name: 'Manage library', exact: true }).click()
  await expect(settings.getByRole('article', { name: skill.name, exact: true })).toBeVisible()
  await settings.getByRole('tab', { name: /^Repository/ }).click()
  await expect(choice).toBeChecked()

  const save = settings.getByRole('button', { name: 'Save Team', exact: true })
  await save.click()
  await expect
    .poll(async () => (await saved()).projects[0]!.team.members[1]!.plugins)
    .toEqual([skill.id])
  const selected = (await saved()).projects[0]!.team
  expect(selected.plugins).toEqual([...team.plugins, skill])
  expect(selected.members[0]).toEqual(team.members[0])
  expect(selected.defaults).toEqual(team.defaults)
  expect(selected.tools).toEqual(team.tools)

  await choice.uncheck()
  expect((await saved()).projects[0]!.team.members[1]!.plugins).toEqual([skill.id])
  await save.click()
  await expect.poll(async () => (await saved()).projects[0]!.team.members[1]!.plugins).toEqual([])
  const deselected = await saved()
  expect(deselected.settings!.global.plugins).toEqual(library)
  expect(deselected.projects[0]!.team.plugins).toEqual(selected.plugins)
  expect(deselected.projects[0]!.team.tools).toEqual(team.tools)
})

test('Team editor selects an unconfigured library service in the Team draft and owns shared definitions', async ({
  openFeedback,
}) => {
  const state = settingsState()
  const team = state.projects[0]!.team
  const service: Plugin = {
    id: 'issue-tracker',
    name: 'Issue tracker',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://tracker.example.invalid/mcp',
    command: '',
    args: [],
    environment: [],
  }
  state.settings!.global.plugins.push({
    plugin: service,
    source: { type: 'local', location: service.url },
    addedAt: 1,
  })
  state.pluginChecks = [
    {
      id: service.id,
      status: 'configuration-required',
      message: 'Set credentials first.',
      tools: [],
    },
  ]
  const page = await openFeedback(state)
  const settings = await openSettings(page, 'repository')
  const editor = settings.locator('.team-agent-editor')
  await settings.getByRole('button', { name: 'Reviewer', exact: true }).click()
  await editor
    .locator('summary')
    .filter({ hasText: /^Capabilities/ })
    .click()
  await expect(
    editor.getByText(/selected for Reviewer\. Choose Save Team to apply\./),
  ).toBeVisible()
  await editor.getByRole('combobox', { name: 'Show', exact: true }).selectOption('mcp')
  await expect(editor.getByRole('checkbox', { name: 'Use Shared skill', exact: true })).toHaveCount(
    0,
  )
  const choice = editor.getByRole('checkbox', { name: 'Use Issue tracker', exact: true })
  await expect(choice).toHaveAccessibleDescription('MCP / Global library / Needs configuration')
  await choice.check()
  await expect(choice).toBeChecked()
  const shared = await openTeamSettings(settings)
  await shared.getByLabel('Plugin name', { exact: true }).first().fill('Updated shared skill')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(team)
  await settings.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[1]!
          .plugins,
    )
    .toEqual([service.id])
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.plugins).toEqual([
    { ...team.plugins[0], name: 'Updated shared skill' },
    team.plugins[1],
    service,
  ])
  expect(saved.projects[0]!.team.members[0]).toEqual(team.members[0])
  expect(saved.projects[0]!.team.tools).toEqual(team.tools)
  expect(saved.settings!.global.plugins).toEqual(state.settings!.global.plugins)
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: true }),
  ])
})

test('context window saves per Agent and hides on unsupported models and custom connections', async ({
  openFeedback,
}, testInfo) => {
  const state = settingsState()
  const windows = { defaultTokens: 200000, longTokens: 1000000 }
  state.connection.models[0]!.contextWindows = windows
  const page = await openFeedback(state)
  const capture = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), scale: 'css' })
  const saved = async () =>
    (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.contextTier
  await setAppearance(page, 'light')
  const settings = await openAgentSettings(page, 'Coordinator')
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  const context = settings.getByRole('combobox', { name: 'Context window' })
  await expect(context).toHaveCount(0)
  await model.selectOption('reasoning-model')
  await expect(context).toHaveValue('')
  await expect(context.locator('option')).toHaveText(['Model default (200K)', 'Long context (1M)'])
  await capture('01-default')
  await settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(context).toBeFocused()
  await context.selectOption('long')
  await expect.poll(saved).toBe('long')
  await expect(context).toBeFocused()
  await capture('02-long')
  await page.reload()
  await page.setViewportSize({ width: 760, height: 620 })
  await setAppearance(page, 'dark')
  await openAgentSettings(page, 'Coordinator')
  await expect(context).toHaveValue('long')
  await capture('03-reloaded')
  await model.selectOption('other-model')
  await expect(context).toHaveCount(0)
  await expect.poll(saved).toBeUndefined()
  await capture('04-unsupported')
  await model.selectOption('reasoning-model')
  await expect(context).toHaveValue('')
  await context.selectOption('long')
  await expect.poll(saved).toBe('long')
  await page.evaluate(
    ({ vendorRef, windows }) =>
      Reflect.get(window.cohort, 'setModelCatalogue')(vendorRef, [
        { id: 'vendor-model', name: 'Vendor model', contextWindows: windows },
      ]),
    { vendorRef, windows },
  )
  await settings
    .getByRole('combobox', { name: 'Provider', exact: true })
    .selectOption('profile:vendor')
  await model.selectOption('vendor-model')
  await expect(context).toHaveCount(0)
  await expect.poll(saved).toBeUndefined()
  await capture('05-custom')
})

test('conversation runtime controls automatically save one Agent and stay consistent with Team settings and reload', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Keep the conversation draft.')
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  await expect(runtime).toHaveText('Choose model')
  await runtime.click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toBeVisible()
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  await expect(model).toHaveValue('')
  const placeholder = model.locator('option[value=""]')
  await expect(placeholder).toHaveText('Choose a model')
  await expect(placeholder).toHaveJSProperty('disabled', true)
  await model.selectOption('reasoning-model')
  await expect(model.locator('option[value=""]')).toHaveCount(0)
  await settings
    .getByRole('combobox', { name: 'Reasoning effort', exact: true })
    .selectOption('high')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({ model: 'reasoning-model', reasoningEffort: 'high' })
  await expect(settings.getByRole('heading')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: 'New custom connection' })).toHaveCount(0)
  await expect(settings.locator('.capability-note, .agent-card-header')).toHaveCount(0)
  await expect(
    settings.getByText('Unsaved changes / kept while navigating. Save Agent to apply.', {
      exact: true,
    }),
  ).toHaveCount(0)
  await settings
    .getByRole('combobox', { name: 'Provider', exact: true })
    .selectOption('profile:vendor')
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('')
  await expect(
    settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }),
  ).toHaveValue('')
  await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('vendor-model')
  await settings
    .getByRole('combobox', { name: 'Reasoning effort', exact: true })
    .selectOption('high')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({ model: 'vendor-model', reasoningEffort: 'high' })
  await page.keyboard.press('Escape')
  await expect(runtime.locator('.agent-runtime-model-name')).toHaveText('Vendor model')
  await expect(runtime.locator('.agent-runtime-effort')).toHaveText('High')
  await expect(runtime.locator('.provider-logo')).toHaveCount(0)
  await expect(runtime).toHaveAttribute('title', /Vendor connection \/ Vendor model \/ high/)

  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await page.getByRole('button', { name: 'Configure model for Reviewer', exact: true }).click()
  await expect(
    settings.getByRole('option', { name: /Inherit Team/, includeHidden: true }),
  ).toHaveCount(0)
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toHaveValue(
    'copilot',
  )
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('')
  await expect(
    settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }),
  ).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Keep the conversation draft.',
  )
  const teamSettings = await openSettings(page, 'repository')
  const editor = teamSettings.locator('.team-agent-editor')
  await editor
    .locator('summary')
    .filter({ hasText: /^Runtime/ })
    .click()
  await expect(editor.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'vendor-model',
  )
  await page.getByRole('button', { name: 'Edit JSON', exact: true }).click()
  const team = teamSchema.parse(
    JSON.parse(
      await page.getByRole('textbox', { name: 'Team Definition JSON', exact: true }).inputValue(),
    ),
  )
  expect(team.members[0]).toMatchObject({
    provider: vendorRef,
    model: 'vendor-model',
    reasoningEffort: 'high',
  })
  expect(team.members[1]).toMatchObject({ model: null })
  expect(team.members[1]?.provider).toBeUndefined()
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'vendor-model',
  )
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toHaveValue(
    'profile:vendor',
  )
})

test('the conversation shows the inherited Team model in the composer and model picker', async ({
  openFeedback,
}) => {
  const state = settingsState()
  state.projects[0]!.team.defaults.model = 'other-model'
  const page = await openFeedback(state)
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  await expect(runtime).toHaveText('Other model')
  await expect(runtime.locator('.agent-runtime-effort')).toHaveCount(0)
  await runtime.click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'other-model',
  )
})

test('explicit Agent settings keep their connection when matching Team defaults', async ({
  openFeedback,
}) => {
  const state = settingsState()
  const team = state.projects[0]!.team
  team.members[0] = {
    ...team.members[0]!,
    settingsMode: 'explicit',
    provider: vendorRef,
    model: 'vendor-model',
    plugins: [],
  }
  const page = await openFeedback(state)
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await settings.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('copilot')
  await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('other-model')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({
      settingsMode: 'explicit',
      provider: { type: 'copilot' },
      model: 'other-model',
      plugins: [],
    })
  await expect(settings.getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.reload()
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toHaveValue(
    'copilot',
  )
})

test('Skill and Tool choices save immediately per Agent and survive reload', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const trigger = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const skills = settings.getByRole('tab', { name: 'Skills', exact: true })
  const tools = settings.getByRole('tab', { name: 'Tools', exact: true })
  const skillPanel = settings.getByRole('tabpanel', { name: 'Skills', exact: true })
  const toolPanel = settings.getByRole('tabpanel', { name: 'Tools', exact: true })
  await openAgentSettings(page, 'Coordinator', 'Skills')
  await expect(skillPanel.getByRole('heading')).toHaveCount(0)
  await expect(skillPanel.getByRole('button')).toHaveCount(3)
  await expect(skillPanel.locator('.capability-note, .agent-card-header, small')).toHaveCount(0)
  await expect(
    settings.getByRole('checkbox', {
      name: 'I trust this Plugin configuration to execute code and access services.',
      exact: true,
    }),
  ).toHaveCount(0)
  await expect(
    settings.getByRole('checkbox', { name: 'Use Shared skill', exact: true }),
  ).toBeChecked()
  const search = skillPanel.getByRole('searchbox', { name: 'Search Skills', exact: true })
  const extra = skillPanel.getByRole('checkbox', { name: 'Use Extra skill', exact: true })
  const shared = skillPanel.getByRole('checkbox', { name: 'Use Shared skill', exact: true })
  await expect(extra).not.toBeChecked()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await shared.click()
  await expect(shared).not.toBeChecked()
  await expect(shared).toBeDisabled()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect(shared).not.toBeChecked()
  await search.fill('extra')
  await extra.check()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({ plugins: ['extra'], excludedPlugins: ['shared'] })
  await search.fill('')
  await expect(extra).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(trigger).toBeFocused()
  await openAgentSettings(page, 'Coordinator', 'Tools')
  await expect(toolPanel.getByRole('heading')).toHaveCount(0)
  await expect(toolPanel.getByRole('button')).toHaveCount(3)
  await expect(toolPanel.locator('.capability-note, .agent-card-header')).toHaveCount(0)
  await expect(
    settings.getByRole('checkbox', { name: 'Use Team built-in defaults', exact: true }),
  ).toHaveCount(0)
  await settings.getByRole('checkbox', { name: 'Use shell tools', exact: true }).uncheck()
  await settings.getByText('Individual tools', { exact: true }).click()
  await settings.getByRole('checkbox', { name: 'Use tool app/project_diff', exact: true }).uncheck()
  await expect(
    settings.getByRole('checkbox', { name: 'Use tool filesystem/write_file', exact: true }),
  ).toBeDisabled()
  await skills.click()
  await tools.click()
  await expect(
    toolPanel.getByRole('checkbox', { name: 'Use tool app/project_diff', exact: true }),
  ).toBeVisible()
  await settings.getByText('Individual tools', { exact: true }).click()
  await expect(
    settings.getByRole('checkbox', { name: 'Use shell tools', exact: true }),
  ).toBeVisible()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.tools,
    )
    .toEqual({ builtins: ['filesystem'], disabled: ['app/project_diff'] })
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]).toMatchObject({
    plugins: ['extra'],
    excludedPlugins: ['shared'],
    tools: { builtins: ['filesystem'], disabled: ['app/project_diff'] },
  })
  expect(saved.projects[0]!.team.members[1]?.tools).toBeUndefined()
  await expect(tools.locator('.agent-settings-tab-count')).toHaveText('1')
  expect(saved.projects[0]!.team.defaults.plugins).toEqual(['shared'])
  expect(saved.projects[0]!.team.tools).toEqual(settingsState().projects[0]!.team.tools)
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: true }),
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: true }),
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: false }),
    expect.objectContaining({ type: 'save-team', acknowledgePluginRisk: false }),
  ])
  await trigger.click()
  await expect(settings).toBeHidden()
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await openAgentSettings(page, 'Reviewer', 'Skills')
  await expect(
    settings.getByRole('checkbox', { name: 'Use Shared skill', exact: true }),
  ).toBeChecked()
  await expect(
    settings.getByRole('checkbox', { name: 'Use Extra skill', exact: true }),
  ).not.toBeChecked()
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await expect(settings).toBeHidden()
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await page.reload()
  await openAgentSettings(page, 'Coordinator', 'Tools')
  await expect(
    settings.getByRole('checkbox', { name: 'Use shell tools', exact: true }),
  ).not.toBeChecked()
  await settings.getByText('Individual tools', { exact: true }).click()
  await expect(
    settings.getByRole('checkbox', { name: 'Use tool app/project_diff', exact: true }),
  ).not.toBeChecked()
  await skills.click()
  await expect(
    settings.getByRole('checkbox', { name: 'Use Shared skill', exact: true }),
  ).not.toBeChecked()
  await expect(
    settings.getByRole('checkbox', { name: 'Use Extra skill', exact: true }),
  ).toBeChecked()
})

for (const { section, type } of [
  { section: 'Skills', type: 'skill' },
  { section: 'Tools', type: 'mcp' },
] as const) {
  test(`${section} keep library choices in place when saved from the conversation`, async ({
    openFeedback,
  }, testInfo) => {
    const state = settingsState()
    const capabilities = ['Build', 'Debug', 'Deploy', 'Explore', 'Plan', 'Review', 'Workspace'].map(
      (name): Plugin => {
        const common = { id: name.toLowerCase(), name: `${name} ${type}`, enabled: true }
        return type === 'skill'
          ? { ...common, type, directory: common.id }
          : {
              ...common,
              type,
              transport: 'http',
              url: `https://${common.id}.example.invalid/mcp`,
              command: '',
              args: [],
              environment: [],
            }
      },
    )
    state.settings!.global.plugins.push(
      ...capabilities.map((plugin) => ({
        plugin,
        source: { type: 'local' as const, location: plugin.id },
        addedAt: 1,
      })),
    )
    const target = capabilities.at(-1)!
    const page = await openFeedback(state)
    if (section === 'Tools') await page.setViewportSize({ width: 760, height: 620 })
    await setAppearance(page, section === 'Skills' ? 'dark' : 'light')
    const settings = await openAgentSettings(page, 'Coordinator', section)
    const panel = settings.getByRole('tabpanel', { name: section, exact: true })
    const list = panel.locator('.agent-capability-list')
    const choice = list.getByRole('checkbox', { name: `Use ${target.name}`, exact: true })
    const measure = async () => ({
      position: await choice.boundingBox(),
      order: await list
        .getByRole('checkbox')
        .evaluateAll((choices) => choices.map((element) => element.getAttribute('value'))),
      scrollTop: await list.evaluate((element) => element.scrollTop),
    })

    await expect(choice).not.toBeChecked()
    await panel.getByRole('searchbox').fill(type)
    await expect(choice).not.toBeChecked()
    await choice.scrollIntoViewIfNeeded()
    const initial = await measure()
    expect(initial.scrollTop).toBeGreaterThan(0)
    await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
    await choice.check()
    await expect(choice).toBeDisabled()
    expect(await measure()).toEqual(initial)

    await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
    await expect(choice).toBeEnabled()
    await expect(choice).toBeChecked()
    const saved = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
    expect(saved.plugins).toContainEqual(target)
    expect(saved.members[0]?.plugins).toContain(target.id)
    expect(await measure(), 'the saved choice should stay under the pointer').toEqual(initial)
    await settings.screenshot({ path: testInfo.outputPath(`${type}-selection.png`), scale: 'css' })

    await choice.uncheck()
    await expect(choice).toBeEnabled()
    await expect(choice).not.toBeChecked()
    const updated = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team
    expect(updated.members[0]?.plugins).not.toContain(target.id)
    expect(await measure()).toEqual(initial)
  })
}

test('failed or stale automatic model saves retain their drafts and recovery actions', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')('Fixture save rejected'))
  await settings
    .getByRole('combobox', { name: 'Model', exact: true })
    .selectOption('reasoning-model')
  await settings
    .getByRole('combobox', { name: 'Reasoning effort', exact: true })
    .selectOption('high')
  await expect(settings.getByRole('alert')).toContainText('Agent configuration was not saved')
  await expect(page.locator('.error-banner')).toContainText('Fixture save rejected')
  await page.getByRole('button', { name: 'Current topic', exact: true }).click()
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await expect(
    settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }),
  ).toHaveValue('high')
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')(null))
  await settings.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({ model: 'reasoning-model', reasoningEffort: 'high' })
  await expect(settings.getByRole('alert')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')('Fixture save rejected'))
  await settings.getByRole('combobox', { name: 'Model', exact: true }).selectOption('other-model')
  await expect(settings.getByRole('alert')).toContainText('Agent configuration was not saved')
  saved.projects[0]!.team.defaults.model = 'other-model'
  saved.projects[0]!.team.defaults.provider = {
    type: 'codex',
  }
  await updateFeedback(page, saved)
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toBeDisabled()
  await expect(settings.getByRole('button', { name: 'Save Agent', exact: true })).toHaveCount(0)
  await expect(settings.getByRole('alert').filter({ hasText: 'changed elsewhere' })).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Discard changes', exact: true })).toHaveCount(
    0,
  )
  await settings.getByRole('button', { name: 'Reload saved settings', exact: true }).click()
  await expect(
    settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }),
  ).toHaveValue('')
})

test('runtime model choices save immediately on every dismissal path while connection changes need a model', async ({
  openFeedback,
}) => {
  const state = settingsState()
  const provider = vendorRef
  state.projects[0]!.team.members[0]!.provider = provider
  const actions = ['blur', 'Escape', 'trigger', 'outside', 'navigation']
  const corrected = { type: 'profile', id: 'second-vendor' } as const
  state.providers!.push({ ...vendor, id: corrected.id, name: 'Second vendor' })
  state.projects[0]!.team.members[0]!.model = 'initial-model'
  const page = await openFeedback(state)
  await page.evaluate(
    ({ provider, corrected, actions }) => {
      Reflect.get(window.cohort, 'setModelCatalogue')(
        provider,
        ['initial-model', ...actions.map((action) => `model-${action}`)].map((id) => ({
          id,
          name: id,
        })),
      )
      Reflect.get(window.cohort, 'setModelCatalogue')(corrected, [
        { id: 'corrected-model', name: 'Corrected model' },
      ])
    },
    { provider, corrected, actions },
  )
  const trigger = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const model = settings.getByRole('combobox', { name: 'Model', exact: true })
  for (const action of actions) {
    await trigger.click()
    if (action === 'blur')
      await settings
        .getByRole('button', { name: 'Retry models', exact: true })
        .or(settings.getByRole('button', { name: 'Refresh models', exact: true }))
        .click()
    await model.selectOption(`model-${action}`)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]
            ?.model,
      )
      .toBe(`model-${action}`)
    await expect(settings.getByRole('alert')).toHaveCount(0)
    if (action === 'blur') {
      await model.press('Tab')
    } else if (action === 'Escape') {
      await model.press(action)
    } else if (action === 'trigger') {
      await trigger.click()
    } else if (action === 'outside') {
      await page.getByRole('button', { name: 'Current topic', exact: true }).click()
    } else {
      await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    }
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]
            ?.model,
      )
      .toBe(`model-${action}`)
    if (action === 'blur') await trigger.click()
    await expect(settings).toBeHidden()
    if (action === 'navigation')
      await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  }
  await trigger.click()
  const selection = settings.getByRole('combobox', { name: 'Provider', exact: true })
  const before = await page.evaluate(() => window.cohort.bootstrap())
  await selection.selectOption('profile:second-vendor')
  await expect(settings.getByRole('alert')).toContainText('choose a model')
  await page.keyboard.press('Escape')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    before.projects[0]!.team,
  )
  await trigger.click()
  await expect(selection).toHaveValue('profile:second-vendor')
  await model.selectOption('corrected-model')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({
      model: 'corrected-model',
      provider: corrected,
    })
})

test('runtime saves leave unsaved Team edits intact and prevent overwriting the new runtime', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const teamSettings = await openSettings(page, 'repository')
  const editor = teamSettings.locator('.team-agent-editor')
  const name = editor.getByRole('textbox', { name: 'Name', exact: true })
  const model = editor.getByRole('combobox', { name: 'Model', exact: true })
  await name.fill('Unsaved Coordinator name')
  await editor
    .locator('summary')
    .filter({ hasText: /^Runtime/ })
    .click()
  await model.selectOption('other-model')
  await teamSettings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await settings
    .getByRole('combobox', { name: 'Model', exact: true })
    .selectOption('reasoning-model')
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
    )
    .toMatchObject({ name: 'Coordinator', model: 'reasoning-model' })
  await page.keyboard.press('Escape')
  await openSettings(page, 'repository')
  await expect(name).toHaveValue('Unsaved Coordinator name')
  await expect(model).toHaveValue('other-model')
  await expect(
    teamSettings.getByRole('alert').filter({ hasText: 'Saved Team changed elsewhere.' }),
  ).toBeVisible()
  await expect(teamSettings.getByRole('button', { name: 'Save Team', exact: true })).toBeDisabled()
})

test('an in-flight runtime save settles into the originating Agent after navigation', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await settings
    .getByRole('combobox', { name: 'Model', exact: true })
    .selectOption('reasoning-model')
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toBeDisabled()
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.model,
    )
    .toBe('reasoning-model')
  await page.getByRole('button', { name: 'Configure model for Reviewer', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'reasoning-model',
  )
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled()
})

test('failed quick selections revert, retain visible errors after reopening and can be retried', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  const trigger = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  for (const { section, option, checked } of [
    { section: 'Skills', option: 'Use Extra skill', checked: false },
    { section: 'Tools', option: 'Use shell tools', checked: true },
  ] as const) {
    await openAgentSettings(page, 'Coordinator', section)
    if (section === 'Skills')
      await settings.getByRole('searchbox', { name: 'Search Skills', exact: true }).fill('extra')
    const selection = settings.getByRole('checkbox', { name: option, exact: true })
    await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')('Fixture save rejected'))
    await selection.click()
    await expect(settings.getByRole('alert')).toContainText('Agent configuration was not saved')
    await expect(page.locator('.error-banner')).toContainText('Fixture save rejected')
    await expect(selection).toBeChecked({ checked })
    await expect(selection).toBeEnabled()
    await trigger.click()
    await openAgentSettings(page, 'Coordinator', section)
    if (section === 'Skills')
      await settings.getByRole('searchbox', { name: 'Search Skills', exact: true }).fill('extra')
    await expect(settings.getByRole('alert')).toContainText('Agent configuration was not saved')
    await expect(selection).toBeChecked({ checked })
    await page.evaluate(() => Reflect.get(window.cohort, 'setSaveError')(null))
    await selection.click()
    await expect(selection).toBeEnabled()
    await expect(selection).toBeChecked({ checked: !checked })
    await expect(settings.getByRole('alert')).toHaveCount(0)
    await trigger.click()
  }
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]).toMatchObject({
    plugins: ['extra'],
    tools: { builtins: ['filesystem'] },
  })
})

test('quick tool selections restore Team inheritance without an extra defaults checkbox', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const settings = await openAgentSettings(page, 'Coordinator', 'Tools')
  const shell = settings.getByRole('checkbox', { name: 'Use shell tools', exact: true })
  await shell.uncheck()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.tools
          ?.builtins,
    )
    .toEqual(['filesystem'])
  await shell.check()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.tools
          ?.builtins,
    )
    .toBeUndefined()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  saved.projects[0]!.team.tools!.builtins.push('git')
  await updateFeedback(page, saved)
  await expect(settings.getByRole('checkbox', { name: 'Use git tools', exact: true })).toBeChecked()
})

test('in-flight quick saves stay scoped across navigation and do not submit model drafts or overwrite other saves', async ({
  openFeedback,
}) => {
  const page = await openFeedback(settingsState())
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await settings
    .getByRole('combobox', { name: 'Provider', exact: true })
    .selectOption('profile:vendor')
  await page.keyboard.press('Escape')
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
  await openAgentSettings(page, 'Coordinator', 'Skills')
  await settings.getByRole('searchbox', { name: 'Search Skills', exact: true }).fill('extra')
  await settings.getByRole('checkbox', { name: 'Use Extra skill', exact: true }).check()
  await expect(
    settings.getByRole('checkbox', { name: 'Use Extra skill', exact: true }),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }),
  ).toBeFocused()
  await openAgentSettings(page, 'Coordinator', 'Tools')
  await expect(
    settings.getByRole('checkbox', { name: 'Use shell tools', exact: true }),
  ).toBeDisabled()
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await openAgentSettings(page, 'Reviewer', 'Tools')
  const reviewerShell = settings.getByRole('checkbox', { name: 'Use shell tools', exact: true })
  await reviewerShell.click()
  await expect(page.locator('.error-banner')).toContainText('already being saved')
  await expect(reviewerShell).toBeChecked()
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toHaveLength(1)
  await page.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]
          ?.plugins,
    )
    .toEqual(['extra'])
  await reviewerShell.uncheck()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[1]?.tools
          ?.builtins,
    )
    .toEqual(['filesystem'])
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]).toMatchObject({ model: null, plugins: ['extra'] })
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
  await expect(settings.getByRole('combobox', { name: 'Provider', exact: true })).toHaveValue(
    'profile:vendor',
  )
  await expect(settings.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('')
  await expect(settings.getByRole('button', { name: 'Save Agent', exact: true })).toHaveCount(0)
})

test('configuration popovers fit both themes at minimum size and BYOK has independent authentication guidance', async ({
  openFeedback,
  application,
}) => {
  const state = settingsState()
  state.connection = { status: 'disconnected', authenticated: false, error: null, models: [] }
  const provider = {
    type: 'openai' as const,
    baseUrl: 'http://127.0.0.1:11434/v1',
    wireApi: 'completions' as const,
  }
  state.providers = [{ id: 'local', name: 'Local Provider', provider, environmentNames: [] }]
  state.projects[0]!.team.members[0]!.provider = { type: 'profile', id: 'local' }
  state.projects[0]!.team.members[0]!.model = 'local-model'
  state.modelConnections = [
    {
      id: 'local-catalogue',
      profileId: 'local',
      name: 'Local Provider',
      provider: 'openai',
      definition: provider,
      status: 'ready',
      authenticated: true,
      error: null,
      signingIn: false,
      login: null,
      models: [{ id: 'local-model', name: 'Local model' }],
    },
  ]
  const page = await openFeedback(state)
  const native = await application.browserWindow(page)
  await native.evaluate((window) => window.setSize(900, 620))
  await native.dispose()
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('A local Provider can be used without Copilot sign-in.')
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Describe goal', exact: true })).toHaveCount(0)
  await expect(page.locator('.composer-footnote')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).not.toHaveAttribute(
    'title',
    /Connect Copilot/,
  )
  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    for (const section of ['Model', 'Skills', 'Tools'] as const) {
      const settings = await openAgentSettings(page, 'Coordinator', section)
      const panel = settings.getByRole('tabpanel', { name: section, exact: true })
      await expect(settings).toBeVisible()
      await expect(settings.getByRole('tab', { name: section, exact: true })).toBeInViewport()
      const layout = await settings.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return {
          left: bounds.left,
          top: bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
          width: innerWidth,
          height: innerHeight,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }
      })
      expect(layout.left).toBeGreaterThanOrEqual(0)
      expect(layout.top).toBeGreaterThanOrEqual(0)
      expect(layout.right).toBeLessThanOrEqual(layout.width)
      expect(layout.bottom).toBeLessThanOrEqual(layout.height)
      expect(layout.overflow).toBe(false)
      await expect(panel.getByRole('heading')).toHaveCount(0)
      await expect(
        panel.locator('.capability-note, .agent-card-header, .agent-card-actions, small'),
      ).toHaveCount(0)
      if (section === 'Model') {
        await expect(panel.getByRole('combobox', { name: 'Model', exact: true })).toBeInViewport()
        const refresh = panel.getByRole('button', { name: 'Refresh models', exact: true })
        await expect(refresh).toBeInViewport()
        await expect(refresh).toHaveAttribute('title', 'Refresh')
        await expect(refresh).toHaveText('')
        await expect(panel.locator('.model-catalog-actions')).toHaveCount(0)
        await expect(
          panel.getByRole('button', { name: 'Manage providers', exact: true }),
        ).toBeInViewport()
      } else {
        await expect(panel.getByRole('button')).toHaveCount(3)
        const select = panel.getByRole('button', { name: 'Select all', exact: true })
        const search = panel.getByRole('searchbox')
        await expect(select).toBeInViewport()
        await expect(search).toBeInViewport()
        await expect(panel.getByText('Team and library', { exact: true })).toHaveCount(0)
        await expect(
          panel.getByRole('button', { name: 'Manage library', exact: true }),
        ).toBeVisible()
        await expect(select).toHaveCSS('border-top-width', '0px')
        await select.hover()
        await expect(select).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        const selectBounds = (await select.boundingBox())!
        const searchBounds = (await search.boundingBox())!
        expect(selectBounds.y + selectBounds.height).toBeLessThan(searchBounds.y)
        expect(selectBounds.x + selectBounds.width).toBeCloseTo(searchBounds.x + searchBounds.width)
        await expect(panel.getByRole('checkbox')).not.toHaveCount(0)
        await search.fill(section === 'Skills' ? 'skill' : 'mcp')
        await expect(
          panel.getByRole('button', { name: 'Select all matching', exact: true }),
        ).toBeInViewport()
        await search.fill('')
      }
      await page.screenshot({
        path: test.info().outputPath(`agent-${section.toLowerCase()}-${theme}.png`),
      })
      const control =
        section === 'Model'
          ? panel.getByRole('combobox', { name: 'Model', exact: true })
          : panel.getByRole('checkbox').first()
      await control.press('Escape')
      await expect(settings).not.toBeVisible()
    }
  }
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('This Agent still uses Copilot.')
  await expect(page.locator('#composer-send-guidance')).toContainText('Connect GitHub Copilot')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Connect to load models', exact: true }),
  ).toBeFocused()
})
