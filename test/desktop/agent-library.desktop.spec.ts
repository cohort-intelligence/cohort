import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  directory,
  execute,
  mockOpenDialog,
  page,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'
import { openAgentPicker, setAppearance } from '../support/settings'
import { mcpPluginSchema } from '../../src/shared/plugin-library'

setupWorkspaceSuite()

test('a saved teammate becomes an independent copy in a second project', async () => {
  const capture = async (step: string) => {
    if (process.env.COHORT_CAPTURE_DIR)
      await page.screenshot({ path: join(process.env.COHORT_CAPTURE_DIR, `${step}.png`) })
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const plugin = mcpPluginSchema.parse({
    id: 'docs-service',
    name: 'Documentation',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://docs.example.invalid/mcp',
  })
  await page.evaluate(
    (plugin) =>
      window.cohort.command({ type: 'add-mcp-plugins', plugins: [{ plugin, credentials: {} }] }),
    plugin,
  )
  await page.reload()
  await setAppearance(page, 'light')
  const starters = (await page.evaluate(() => window.cohort.bootstrap())).settings!.global
    .agentTemplates
  await openAgentPicker(page)
  await capture('00-starters')
  const starter = starters.find((template) => !template.plugins.length)!
  await dialog
    .locator('.template-row')
    .filter({ has: page.getByText(starter.name, { exact: true }) })
    .getByRole('button', { name: 'Use template' })
    .click()
  await expect(dialog.getByLabel('Instructions (required)')).toHaveValue(starter.prompt)
  await dialog.getByLabel('Name (required)').fill('Code Reviewer')
  await dialog.getByRole('checkbox', { name: 'Use Documentation' }).check()
  await dialog
    .getByLabel('Instructions (required)')
    .fill('Review changes for regressions. Cite the affected files.')
  await button('Create Agent').click()
  const source = page.getByRole('tab', { name: 'Code Reviewer', exact: true })
  await page.getByRole('button', { name: /^Project Team \(/ }).click()
  await source.click({ button: 'right' })
  const save = page.getByRole('menuitem', { name: 'Save to Agent Library' })
  await expect(save).toBeVisible()
  await capture('01-menu')
  await save.click()
  await dialog.getByLabel('When to use').fill('Review a change before merging.')
  await capture('02-save')
  await button('Save template').click()
  await expect(dialog).toBeHidden()
  const before = await page.evaluate(() => window.cohort.bootstrap())
  const original = before.projects[0]!
  const template = before.settings!.global.agentTemplates.at(-1)!
  expect(template.name).toBe('Code Reviewer')
  await page.evaluate(
    (template) =>
      window.cohort.command({
        type: 'save-agent-template',
        template: {
          ...template,
          plugins: [...template.plugins, { id: 'missing', name: 'Issue tracker', type: 'mcp' }],
        },
      }),
    template,
  )
  const second = join(directory, 'second-project')
  await mkdir(second)
  await execute('git', ['init', '--quiet'], { cwd: second })
  const picker = await mockOpenDialog([[second]])
  try {
    await page.evaluate(() => window.cohort.openProject())
  } finally {
    await picker.restore()
  }
  await page.reload()
  await setAppearance(page, 'dark')
  await page.setViewportSize({ width: 960, height: 720 })
  await openAgentPicker(page)
  await expect(dialog).toContainText('Issue tracker: Missing from global library')
  await capture('03-pick')
  await button('Manage library').click()
  await expect(button('New template')).toBeVisible()
  await capture('04-manage')
  const custom = page.locator('.template-row').filter({ hasText: 'Code Reviewer' })
  await custom.getByRole('button', { name: 'Edit' }).click()
  await expect(dialog.getByLabel('When to use')).toHaveValue(template.description)
  await capture('05-edit')
  await dialog.getByRole('searchbox').fill('Documentation')
  await button('Clear matching').click()
  await dialog.getByRole('searchbox').fill('')
  await button('Selected only').click()
  await expect(dialog.getByRole('checkbox', { name: 'Use Issue tracker' })).toBeChecked()
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await button('Selected only').click()
  await button('Select all').click()
  await dialog.getByLabel('When to use').fill('Review a pull request.')
  await button('Save template').click()
  await expect(dialog).toBeHidden()
  await page.locator('.settings-back').click()
  await openAgentPicker(page)
  await dialog.getByRole('searchbox').fill('pull request')
  await button('Skip unavailable and continue').click()
  await expect(dialog.getByLabel('Instructions (required)')).toHaveValue(template.prompt)
  await dialog.getByLabel('Instructions (required)').fill('Review database migrations first.')
  await capture('06-customize')
  await button('Create Agent').click()
  await button('Project Team (2)').click()
  await expect(source).toBeVisible()
  await page.keyboard.press('Escape')
  await capture('07-created')
  await openAgentPicker(page)
  await button('Manage library').click()
  await custom.getByRole('button', { name: 'Duplicate' }).click()
  await expect(dialog.getByLabel('Name (required)')).toHaveValue('Code Reviewer copy')
  await dialog.press('Escape')
  await expect(dialog).toBeHidden()
  await custom.getByRole('button', { name: 'Delete' }).click()
  await capture('08-delete')
  await button('Delete template').click()
  await expect(custom).toBeHidden()
  const after = await page.evaluate(() => window.cohort.bootstrap())
  expect(after.settings!.global.agentTemplates).toEqual(starters)
  expect(after.projects.find((item) => item.id === original.id)?.team).toEqual(original.team)
  const copy = after.projects.find((item) => item.id !== original.id)!.team.members.at(-1)!
  expect(copy).toMatchObject({
    name: template.name,
    prompt: 'Review database migrations first.',
    plugins: [plugin.id],
  })
  expect(copy.id).not.toBe(original.team.members.at(-1)!.id)
})
