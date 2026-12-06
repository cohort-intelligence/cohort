import { expect, test } from '@playwright/test'
import { SettingsStore } from '../../src/main/storage/settings-store'
import { mcpPluginSchema } from '../../src/shared/plugin-library'
import { openSettings } from '../support/settings'
import {
  data,
  initialStatus,
  page,
  setupWorkspaceSuite,
  sourceStatus,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('quick UI creation uses the native bridge and persists a single independent Agent without starting work', async () => {
  await page.bringToFront()
  const before = await page.evaluate(() => window.cohort.bootstrap())
  await page.locator('.sidebar').getByRole('button', { name: 'New Agent', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
  await dialog
    .getByRole('textbox', { name: 'Name (required)', exact: true })
    .fill('Native specialist')
  await dialog
    .getByRole('textbox', { name: 'Instructions (required)', exact: true })
    .fill('Inspect assigned work only after a direct request.')
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Native specialist', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  const team = saved.projects[0]!.team
  expect(team.members.slice(0, -1)).toEqual(before.projects[0]!.team.members)
  expect(team.defaults).toEqual(before.projects[0]!.team.defaults)
  expect(team.members.at(-1)).toMatchObject({
    name: 'Native specialist',
    settingsMode: 'explicit',
    provider: { type: 'copilot' },
    plugins: [],
  })
  expect(saved.discussions).toEqual(before.discussions)
  expect(saved.agentRuns).toEqual([])
  expect((await new SettingsStore(data).repository(saved.activeProjectId!)).team).toEqual(team)
  expect(await sourceStatus()).toBe(initialStatus)
  await openSettings(page, 'repository')
  const panel = page.getByRole('region', { name: 'Agent Team', exact: true })
  const editor = panel.locator('.team-agent-editor')
  await expect(editor).toHaveAccessibleName('Native specialist')
  await expect(editor).toBeFocused()
  await expect(
    panel.getByRole('button', { name: /^Native specialist/, pressed: true }),
  ).toBeVisible()
  for (const member of [team.members.at(-1)!, team.members[0]!]) {
    if (member.role === 'coordinator')
      await panel.getByRole('button', { name: member.name, exact: true }).click()
    const name = editor.getByRole('textbox', { name: 'Name', exact: true })
    await name.click()
    await name.press('End')
    await name.pressSequentially('XYZ', { delay: 50 })
    await expect(name).toHaveValue(`${member.name}XYZ`)
    await expect(name).toBeFocused()
  }
  expect((await new SettingsStore(data).repository(saved.activeProjectId!)).team).toEqual(team)
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Native specialist', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('equivalent MCP mappings remain assignable after reload while genuinely different definitions remain blocked', async () => {
  const before = await page.evaluate(() => window.cohort.bootstrap())
  const project = before.projects[0]!
  const plugin = mcpPluginSchema.parse({
    id: 'native-order-mcp',
    name: 'Native order service',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://native-order.example.invalid/mcp',
    headerEnvironment: {
      'X-First': 'COHORT_TEST_NATIVE_ORDER_FIRST',
      'X-Second': 'COHORT_TEST_NATIVE_ORDER_SECOND',
    },
  })
  await page.evaluate(
    (plugin) =>
      window.cohort.command({
        type: 'add-mcp-plugins',
        plugins: [{ plugin, credentials: {} }],
      }),
    plugin,
  )
  const team = {
    ...project.team,
    plugins: [
      ...project.team.plugins,
      {
        ...plugin,
        headerEnvironment: {
          'X-Second': 'COHORT_TEST_NATIVE_ORDER_SECOND',
          'X-First': 'COHORT_TEST_NATIVE_ORDER_FIRST',
        },
      },
    ],
  }
  await page.evaluate(
    ({ projectId, team }) =>
      window.cohort.command({ type: 'save-team', projectId, team, acknowledgePluginRisk: true }),
    { projectId: project.id, team },
  )
  await page.reload()
  await page.getByRole('button', { name: 'New Agent', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Agent', exact: true })
  const capability = dialog.getByRole('checkbox', { name: 'Use Native order service', exact: true })
  await expect(capability).toBeEnabled()
  await capability.check()
  await dialog
    .getByRole('textbox', { name: 'Name (required)', exact: true })
    .fill('Native MCP specialist')
  await dialog
    .getByRole('textbox', { name: 'Instructions (required)', exact: true })
    .fill('Use assigned capabilities only after a direct request.')
  await dialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(dialog).toBeHidden()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members.at(-1)).toMatchObject({
    name: 'Native MCP specialist',
    plugins: [plugin.id],
  })
  expect((await new SettingsStore(data).repository(project.id)).team).toEqual(
    saved.projects[0]!.team,
  )
  expect(saved.agentRuns).toEqual([])
  const changedTeam = saved.projects[0]!.team
  changedTeam.plugins = changedTeam.plugins.map((entry) =>
    entry.id === plugin.id
      ? {
          ...plugin,
          headerEnvironment: {
            ...plugin.headerEnvironment,
            'X-First': 'COHORT_TEST_NATIVE_ORDER_CHANGED',
          },
        }
      : entry,
  )
  await page.evaluate(
    ({ projectId, team }) =>
      window.cohort.command({ type: 'save-team', projectId, team, acknowledgePluginRisk: true }),
    { projectId: project.id, team: changedTeam },
  )
  await page.reload()
  await page.getByRole('button', { name: 'New Agent', exact: true }).click()
  await expect(capability).toBeDisabled()
  await expect(dialog.getByText(/Team and library definitions differ/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
})
