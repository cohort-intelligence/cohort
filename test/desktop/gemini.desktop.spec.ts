import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { test } from '../support/feedback-test'
import {
  openAgentSettings,
  openSettings,
  openTeamSettings,
  setAppearance,
} from '../support/settings'

test.use({ electronEnv: { COPILOT_CLI_PATH: resolve('test', 'support', 'no-copilot-runtime') } })
const execute = promisify(execFile)

test('Gemini uses the subscription catalogue, assigned Skills and approved Project tools in Electron', async ({
  application,
  directory,
}, testInfo) => {
  test.setTimeout(180_000)
  const bin = join(directory, 'bin')
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  const scenario = join(directory, 'scenario.json')
  const trace = join(directory, 'trace.jsonl')
  await mkdir(bin)
  await writeFile(executable, '', { mode: 0o700 })
  await writeFile(scenario, JSON.stringify({ waitForLogin: true }))
  await writeFile(trace, '')
  await application.evaluate(
    (_electron, { bin, executable, fixture, scenario, trace, delimiter }) => {
      const child = process.getBuiltinModule('node:child_process')!
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')!
      const path = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
      process.env[path] = `${bin}${delimiter}${process.env[path] ?? ''}`
      process.env.GEMINI_API_KEY = 'unselected-desktop-fixture-key'
      const spawn = child.spawn
      child.spawn = ((file: string, args: string[], options: Parameters<typeof spawn>[2]) =>
        file === executable
          ? spawn(process.execPath, [fixture, scenario, trace, ...args], {
              ...options,
              env: { ...options?.env, ELECTRON_RUN_AS_NODE: '1' },
            })
          : spawn(file, args, options)) as typeof spawn
      syncBuiltinESMExports()
    },
    {
      bin,
      executable,
      fixture: resolve('test', 'support', 'antigravity-cli.cjs'),
      scenario,
      trace,
      delimiter,
    },
  )

  const projectDir = join(directory, 'subscription-demo')
  await mkdir(projectDir)
  await writeFile(join(projectDir, 'guide.txt'), 'Project read verified.')
  await writeFile(
    join(projectDir, 'package.json'),
    JSON.stringify({ scripts: { test: 'echo Fixture project check passed.' } }),
  )
  const skillSource = join(directory, 'release-checklist')
  await mkdir(join(skillSource, 'references'), { recursive: true })
  await writeFile(
    join(skillSource, 'SKILL.md'),
    '---\nname: release-checklist\ndescription: Verify the release evidence.\n---\nRead references/criteria.md before reporting.\n',
  )
  await writeFile(join(skillSource, 'references', 'criteria.md'), 'Required check: test.')
  const git = async (...args: string[]) =>
    execute('git', [...(await gitArguments(projectDir)), ...args], {
      cwd: projectDir,
      env: gitEnvironment(),
    })
  await git('init', '--initial-branch=main', '--quiet')
  await git(
    '-c',
    'user.name=Gemini Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '--quiet',
    '-m',
    'Gemini subscription fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )

  const page = await application.firstWindow()
  await setAppearance(page, 'light')
  await openSettings(page, 'global', 'providers')
  const accounts = page.getByRole('region', { name: 'Built-in accounts', exact: true })
  const gemini = accounts.locator('.provider-row').filter({ hasText: 'Google Gemini' })
  const signIn = gemini.getByRole('button', { name: 'Sign in to Google Gemini', exact: true })
  const accountStatus = gemini.getByRole('status')
  await expect(accountStatus).toHaveText('Not connected')
  await signIn.click()
  await expect(accountStatus).toHaveText('Waiting for browser sign-in')
  await expect.poll(() => readFile(trace, 'utf8')).toContain('"methodId":"oauth-personal"')
  await gemini.getByRole('button', { name: 'Cancel Google Gemini sign-in', exact: true }).click()
  await expect(accountStatus).toHaveText('Not connected')

  await writeFile(scenario, '{}')
  await signIn.click()
  await expect(accountStatus).toHaveText('Connected')
  await expect(gemini.locator('input[type=password]')).toHaveCount(0)
  await page
    .locator('.providers-settings')
    .screenshot({ path: testInfo.outputPath('gemini-built-in-account.png') })
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.modelConnections?.find(({ id }) => id === 'gemini')).toMatchObject({
    authenticated: true,
    models: [
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
    ],
  })
  expect(snapshot.providers).toHaveLength(0)
  expect(JSON.stringify(snapshot)).not.toContain('fixture-only-secret')

  await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
  await application.evaluate(({ dialog }, projectDir) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [projectDir] }
    }
  }, projectDir)
  await page.evaluate(() => window.cohort.openProject())
  await openTeamSettings(await openSettings(page, 'repository'))
  const defaults = page.getByRole('region', { name: 'Team runtime defaults', exact: true })
  await expect(defaults.getByRole('alert')).toContainText(
    'requires the built-in Google Gemini account',
  )
  const provider = defaults.getByRole('combobox', { name: 'Provider', exact: true })
  await provider.selectOption('gemini')
  await expect(provider.locator('option:checked')).toHaveText('Google Gemini account')
  await expect(defaults.getByLabel('Provider endpoint', { exact: true })).toHaveCount(0)
  const model = defaults.getByRole('combobox', { name: 'Default model', exact: true })
  await model.selectOption('gemini-4-hydrogen')
  await page.getByRole('button', { name: 'Save Team', exact: true }).click()
  const savedTeam = () =>
    page.evaluate(async () => (await window.cohort.bootstrap()).projects[0]?.team)
  const team = {
    defaults: { provider: { type: 'gemini' }, model: 'gemini-4-hydrogen' },
  }
  await expect.poll(savedTeam).toMatchObject(team)
  await defaults.screenshot({ path: testInfo.outputPath('gemini-subscription-model.png') })
  await page.evaluate(
    async ({ skillSource, command, fixture }) => {
      const preview = await window.cohort.previewSkills({ type: 'local', value: skillSource })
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
        id: 'release-evidence',
        type: 'mcp',
        name: 'Release evidence',
        enabled: true,
        transport: 'stdio',
        command,
        args: [fixture],
        url: '',
        environment: [],
      })
      project.team.members[0]!.plugins.push('release-evidence')
      await window.cohort.command({
        type: 'save-team',
        projectId: project.id,
        team: project.team,
        acknowledgePluginRisk: true,
      })
    },
    {
      skillSource,
      command: process.execPath,
      fixture: resolve('test', 'support', 'mcp-plugin-fixture.mjs'),
    },
  )
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()

  const projectId = (await page.evaluate(() => window.cohort.bootstrap())).activeProjectId!
  const discussion = () =>
    page.evaluate(async (id) => {
      const { discussions } = await window.cohort.bootstrap()
      return discussions.find((item) => item.projectId === id && !item.archived)
    }, projectId)
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect.poll(discussion).toBeTruthy()
  const runtime = page.getByRole('button', { name: 'Configure model for Coordinator', exact: true })
  await expect(runtime.locator('.provider-logo')).toBeVisible()
  await expect(runtime.locator('.agent-runtime-effort')).toHaveCount(0)
  const skills = await openAgentSettings(page, 'Coordinator', 'Skills')
  const assigned = skills.getByRole('checkbox', { name: 'Use release-checklist', exact: true })
  await expect(assigned).toBeEnabled()
  await assigned.check()
  await expect(assigned).toBeChecked()
  await skills.screenshot({ path: testInfo.outputPath('gemini-assigned-skill.png') })
  await page.keyboard.press('Escape')
  const saved = (await savedTeam())!
  const skillId = saved.plugins.find(({ type }) => type === 'skill')!.id
  expect(saved.members[0]!.plugins).toContain(skillId)
  await page.evaluate(
    (discussionId) =>
      window.cohort.command({
        type: 'rename-discussion',
        discussionId,
        title: 'Gemini subscription - integration test',
      }),
    (await discussion())!.id,
  )
  await page.reload()
  await setAppearance(page, 'dark')
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((native) => native.setSize(1050, 720))
  await expect.poll(savedTeam).toMatchObject(team)
  const mcpId = `plugin_${createHash('sha256').update('release-evidence').digest('hex').slice(0, 16)}`
  const reply =
    'Read the release Skill and project file, used the approved MCP and Shell tools, and ran the project check. The denied file was not written.'
  await writeFile(
    scenario,
    JSON.stringify({
      reply,
      toolCalls: [
        {
          name: 'read_skill',
          args: { skillId, path: 'SKILL.md' },
          expectText: 'Read references/criteria.md',
        },
        {
          name: 'read_skill',
          args: { skillId, path: 'references/criteria.md' },
          expectText: 'Required check: test.',
        },
        {
          name: 'filesystem__read_text_file',
          args: { path: join(projectDir, 'guide.txt') },
          expectText: 'Project read verified.',
        },
        {
          name: 'filesystem__write_file',
          args: { path: join(projectDir, 'denied.txt'), content: 'Not authorized' },
          isError: true,
          expectText: 'Permission denied',
        },
        {
          name: 'filesystem__write_file',
          args: { path: join(projectDir, 'approved.txt'), content: 'Approved write' },
        },
        { name: `${mcpId}__lookup`, args: {}, isError: true, expectText: 'Permission denied' },
        { name: `${mcpId}__lookup`, args: {}, expectText: 'Fixture result.' },
        {
          name: 'shell',
          args: { command: 'echo Cohort shell verified' },
          expectText: 'Cohort shell verified',
        },
        { name: 'run_project_check', args: { name: 'test' }, expectText: '"status": "passed"' },
      ],
    }),
  )
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Use the release checklist and verify this demo project.')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  const pending = page.getByRole('region', { name: 'Pending approvals', exact: true })
  const write = pending.getByRole('article', { name: 'Run filesystem/write_file', exact: true })
  await expect(write).toBeVisible({ timeout: 45_000 })
  const deniedApproval = await write.getAttribute('data-approval-id')
  await expect(write.getByText(/denied[.]txt/)).toBeVisible()
  await write.screenshot({ path: testInfo.outputPath('gemini-project-tool-approval.png') })
  await write.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(readFile(join(projectDir, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(write).not.toHaveAttribute('data-approval-id', deniedApproval!)
  await write.getByRole('button', { name: 'Allow once', exact: true }).click()
  const mcpApproval = pending.getByRole('article', { name: `Run ${mcpId}/lookup`, exact: true })
  await expect(mcpApproval).toBeVisible({ timeout: 30_000 })
  const deniedMcp = await mcpApproval.getAttribute('data-approval-id')
  await mcpApproval.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(mcpApproval).not.toHaveAttribute('data-approval-id', deniedMcp!)
  await mcpApproval.getByRole('button', { name: 'Allow once', exact: true }).click()
  await pending
    .getByRole('article', { name: 'Run builtin/shell', exact: true })
    .getByRole('button', { name: 'Allow once', exact: true })
    .click()
  await pending
    .getByRole('article', { name: 'Run project check: test', exact: true })
    .getByRole('button', { name: 'Allow once', exact: true })
    .click()
  await expect(page.getByText(reply, { exact: true })).toBeVisible()
  expect(await readFile(join(projectDir, 'approved.txt'), 'utf8')).toBe('Approved write')
  await expect(readFile(join(projectDir, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(trace, 'utf8')).toContain(
    '"method":"fixture/tool-result","name":"run_project_check","isError":false',
  )
  await expect.poll(discussion).toMatchObject({
    status: 'idle',
    error: null,
    messages: expect.arrayContaining([
      expect.objectContaining({ role: 'assistant', content: reply }),
    ]),
  })
  await expect
    .poll(async () => (await page.evaluate(() => window.cohort.bootstrap())).agentRuns)
    .toEqual([])
  expect((await page.evaluate(() => window.cohort.bootstrap())).checks).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'test', status: 'passed' })]),
  )
  await page.screenshot({ path: testInfo.outputPath('gemini-project-tool-results.png') })

  await openSettings(page, 'global', 'providers')
  await gemini.getByRole('button', { name: 'Sign out of Google Gemini', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(accountStatus).toHaveText('Not connected')
  await expect.poll(savedTeam).toMatchObject(team)
  expect(await readFile(trace, 'utf8')).toContain('"method":"logout"')
})
