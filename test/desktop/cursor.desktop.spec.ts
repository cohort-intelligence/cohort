import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import {
  openSettings,
  openAgentSettings,
  openTeamSettings,
  setAppearance,
} from '../support/settings'

test.use({ electronEnv: { UV_OFFLINE: '1' } })

test.beforeEach(async ({ application, directory }) => {
  const scenario = join(directory, 'cursor.json')
  await writeFile(scenario, '{}')
  await application.evaluate(
    ({ shell }, { fixture, scenario }) => {
      const child = process.getBuiltinModule('node:child_process')!
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')!
      const spawn = child.spawn
      child.spawn = ((file: string, args: string[], options: Parameters<typeof spawn>[2]) =>
        args?.[0]?.endsWith('cursor-worker.js')
          ? spawn(file, [fixture, args[0], scenario], options)
          : spawn(file, args, options)) as typeof spawn
      syncBuiltinESMExports()
      shell.openExternal = async (url) => {
        if (!url.startsWith('https://cursor.com/loginDeepControl?challenge=synthetic'))
          throw new Error('Unexpected browser request')
      }
    },
    { fixture: resolve('test/support/cursor-worker.mjs'), scenario },
  )
})

test.afterEach(async ({ application }, info) => {
  if (info.status === 'passed') return
  const page = await application.firstWindow()
  const stop = page.getByRole('button', { name: 'Stop response', exact: true })
  if (await stop.isVisible()) await stop.click({ timeout: 1500 }).catch(() => {})
})

test('Cursor signs in and runs only cohort tools in a Project', async ({
  application,
  directory,
}, info) => {
  test.setTimeout(180000)
  const page = await application.firstWindow()
  const capture = (step: string) =>
    page.screenshot({ path: info.outputPath(step + '.png'), scale: 'css' })
  const scenario = join(directory, 'cursor.json')
  await setAppearance(page, 'light')
  await openSettings(page, 'global', 'providers')
  const row = page.locator('.model-account').filter({ hasText: 'Cursor' })
  const signIn = row.getByRole('button', { name: /Sign in to Cursor/ })
  const status = row.getByRole('status')
  await expect(status).toHaveText('Not connected')
  await capture('01-accounts')
  await writeFile(scenario, JSON.stringify({ hold: true }))
  await signIn.click()
  await expect(row.getByText('Open sign-in page')).toBeVisible()
  await capture('02-browser')
  await row.getByText('Cancel sign-in').click()
  await expect(status).toHaveText('Not connected')
  await capture('02b-cancelled')
  await writeFile(scenario, '{}')
  await signIn.click()
  await expect(status).toHaveText('Connected')
  await capture('03-connected')
  const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
  expect(JSON.stringify(await snapshot())).not.toContain('fixture-cursor-browser-key')
  const root = join(directory, 'release')
  await mkdir(root)
  await writeFile(join(root, 'AGENTS.md'), 'Review the release guide.')
  await writeFile(
    join(root, 'guide.txt'),
    'Project guide.\n' + '版本说明'.repeat(3600) + '\nEnd of guide.',
  )
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { test: 'echo Release check passed' } }),
  )
  const skill = join(directory, 'review')
  await mkdir(skill)
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: review\ndescription: Review a project release.\n---\nRead criteria.md first.',
  )
  await writeFile(join(skill, 'criteria.md'), 'Run the release checks.')
  await page.getByRole('button', { name: 'Back to chat' }).click()
  await application.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, root)
  await page.evaluate(() => window.cohort.openProject())
  await openTeamSettings(await openSettings(page, 'repository'))
  const defaults = page.getByRole('region', { name: 'Team runtime defaults' })
  await defaults.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('cursor')
  await defaults
    .getByRole('combobox', { name: 'Default model', exact: true })
    .selectOption('cursor-fixture')
  await defaults.scrollIntoViewIfNeeded()
  await capture('04-team-model')
  await page.getByRole('button', { name: 'Save Team', exact: true }).click()
  await expect
    .poll(async () => (await snapshot()).projects[0]?.team.defaults.model)
    .toBe('cursor-fixture')
  await page.evaluate(
    async ({ skill, command, fixture }) => {
      const preview = await window.cohort.previewSkills({ type: 'local', value: skill })
      await window.cohort.command({
        type: 'import-skills',
        previewId: preview.id,
        selected: [preview.skills[0]!.id],
      })
      const project = (await window.cohort.bootstrap()).projects[0]!
      project.team.tools = {
        builtins: ['filesystem', 'shell'],
        permissions: { 'builtin/shell': 'ask' },
      }
      project.team.plugins.push({
        id: 'evidence',
        name: 'Evidence',
        type: 'mcp',
        enabled: true,
        transport: 'stdio',
        command,
        args: [fixture],
        url: '',
        environment: [],
      })
      project.team.members[0]!.plugins.push('evidence')
      await window.cohort.command({
        type: 'save-team',
        projectId: project.id,
        team: project.team,
        acknowledgePluginRisk: true,
      })
    },
    { skill, command: process.execPath, fixture: resolve('test/support/mcp-plugin-fixture.mjs') },
  )
  await page.getByRole('button', { name: 'Back to workspace' }).click()
  const projectId = (await snapshot()).activeProjectId!
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect
    .poll(async () => (await snapshot()).discussions.find((d) => d.projectId === projectId)?.id)
    .toBeTruthy()
  const discussionId = (await snapshot()).discussions.find((d) => d.projectId === projectId)!.id
  await page.evaluate(
    (discussionId) =>
      window.cohort.command({ type: 'rename-discussion', discussionId, title: 'Release review' }),
    discussionId,
  )
  const skills = await openAgentSettings(page, 'Coordinator', 'Skills')
  const assigned = skills.getByRole('checkbox', { name: 'Use review', exact: true })
  await assigned.check()
  await expect(assigned).toBeChecked()
  await capture('04b-skill')
  await page.keyboard.press('Escape')
  const skillId = (await snapshot()).projects[0]!.team.plugins.find(
    (item) => item.type === 'skill',
  )!.id
  const mcpId = 'plugin_' + createHash('sha256').update('evidence').digest('hex').slice(0, 16)
  const reply =
    'The release check passed. I saved the approved notes and left the denied file untouched.'
  await writeFile(
    scenario,
    JSON.stringify({
      reply,
      instructions: { '/AGENTS.md': 'Review the release guide.' },
      calls: [
        { name: 'read_skill', args: { skillId, path: 'SKILL.md' }, contains: 'criteria.md' },
        {
          name: 'read_skill',
          args: { skillId, path: 'criteria.md' },
          contains: 'Run the release checks.',
        },
        {
          name: 'filesystem__read_text_file',
          args: { path: join(root, 'guide.txt') },
          contains: 'Project guide.',
          nextPageContains: 'End of guide.',
        },
        {
          name: 'filesystem__write_file',
          args: { path: join(root, 'denied.txt'), content: 'Denied' },
          isError: true,
        },
        {
          name: 'filesystem__write_file',
          args: { path: join(root, 'notes.txt'), content: 'Approved' },
        },
        { name: mcpId + '__lookup', args: {}, isError: true },
        { name: mcpId + '__lookup', args: {}, contains: 'Fixture result.' },
        { name: 'shell', args: { command: 'echo Release ready' }, contains: 'Release ready' },
        { name: 'run_project_check', args: { name: 'test' }, contains: 'passed' },
      ],
    }),
  )
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Review the release, save the notes and run the project checks.')
  await capture('05-message')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  const approvals = page.getByRole('region', { name: 'Pending approvals' })
  const decide = async (name: string, step: string, allow: boolean) => {
    const card = approvals.getByRole('article', { name, exact: true })
    await expect(card).toBeVisible({ timeout: 30000 })
    const id = await card.getAttribute('data-approval-id')
    if (name === 'Run filesystem/write_file') {
      await expect(card.locator('pre')).toContainText(allow ? 'notes.txt' : 'denied.txt')
      await card.locator('pre').evaluate((element) => element.scrollIntoView({ block: 'center' }))
    }
    await capture(step)
    await card.getByRole('button', { name: allow ? 'Allow once' : 'Deny', exact: true }).click()
    await expect(approvals.locator(`[data-approval-id="${id}"]`)).toHaveCount(0)
  }
  await decide('Run filesystem/write_file', '06-deny-write', false)
  await decide('Run filesystem/write_file', '07-allow-write', true)
  await decide('Run ' + mcpId + '/lookup', '08-deny-mcp', false)
  await decide('Run ' + mcpId + '/lookup', '09-allow-mcp', true)
  await decide('Run builtin/shell', '10-shell', true)
  await decide('Run project check: test', '11-check', true)
  await expect(page.getByText(reply, { exact: true })).toBeVisible()
  await expect.poll(async () => (await snapshot()).agentRuns).toEqual([])
  expect((await snapshot()).checks).toContainEqual(expect.objectContaining({ status: 'passed' }))
  expect(await readFile(join(root, 'notes.txt'), 'utf8')).toEqual('Approved')
  await expect(readFile(join(root, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  await capture('12-result')
  await openSettings(page, 'global', 'providers')
  await row.getByRole('button', { name: /Sign out of Cursor/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('revoke')
  await capture('13-sign-out')
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(status).toHaveText('Not connected')
  await capture('14-disconnected')
})

test('Cursor API connection selects its own catalogue in Instant', async ({
  application,
}, info) => {
  const page = await application.firstWindow()
  const capture = (step: string) =>
    page.screenshot({ path: info.outputPath(step + '.png'), scale: 'css' })
  await setAppearance(page, 'dark')
  const native = await application.browserWindow(page)
  await native.evaluate((win) => win.setSize(1000, 720))
  const settings = await openSettings(page, 'global', 'providers')
  await capture('14b-custom')
  await settings.getByRole('button', { name: 'New custom connection' }).click()
  const form = settings.getByRole('region', { name: 'New custom connection' })
  await form.getByRole('combobox', { name: 'Harness' }).selectOption('cursor')
  await expect(form.getByRole('textbox', { name: 'Variable name' })).toHaveValue('CURSOR_API_KEY')
  await expect(form.getByRole('textbox', { name: /Endpoint/ })).toHaveCount(0)
  await form.getByRole('textbox', { name: 'Connection name (required)' }).fill('Review account')
  await form.getByLabel('Secret value', { exact: true }).fill('fixture-cursor-custom-key')
  await form.scrollIntoViewIfNeeded()
  await capture('15-api-key')
  await form.getByRole('button', { name: 'Save connection' }).click()
  const row = settings.locator('.provider-row').filter({ hasText: 'Review account' })
  await expect(row.getByRole('status')).toHaveText('Not checked')
  await row.scrollIntoViewIfNeeded()
  await capture('16-saved')
  await row.getByRole('button', { name: 'Check Review account' }).click()
  await expect(row.getByRole('status')).toHaveText('Connected')
  await capture('17-checked')
  await settings.getByRole('button', { name: 'Back to chat' }).click()
  const editor = await openAgentSettings(page, 'cohort')
  await editor
    .getByRole('combobox', { name: 'Provider', exact: true })
    .selectOption({ label: 'Review account' })
  await editor.getByRole('combobox', { name: 'Model', exact: true }).selectOption('api-fixture')
  await capture('18-instant-model')
  await page.keyboard.press('Escape')
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Check that the connection is working.')
  await capture('18b-instant-message')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await expect(page.getByText('Fixture response.', { exact: true })).toBeVisible()
  await expect
    .poll(async () => await page.evaluate(() => window.cohort.bootstrap().then((s) => s.agentRuns)))
    .toEqual([])
  expect(JSON.stringify(await page.evaluate(() => window.cohort.bootstrap()))).not.toContain(
    'fixture-cursor-custom-key',
  )
  await capture('19-instant-result')
})
