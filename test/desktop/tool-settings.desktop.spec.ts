import { expect, test, type ElectronApplication } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { StoragePaths, toolProjectId, toolSessionId } from '../../src/main/storage/paths'
import { ToolGrantStore } from '../../src/main/tools/storage/grants'
import { toolIdentity } from '../../src/main/tools/permissions'
import { shellTool } from '../../src/main/tools/providers/shell'
import { launchDesktop } from '../support/desktop'
import { openSettings, openTeamSettings } from '../support/settings'

const execute = promisify(execFile)

test('Tool permissions, scoped grants and live modes persist; local approvals can be revoked', async () => {
  test.setTimeout(120_000)
  const root = await mkdtemp(join(tmpdir(), 'cohort-tool-settings-ui-'))
  const source = join(root, 'source')
  const data = join(root, 'data')
  let application: ElectronApplication | undefined
  const errors: string[] = []
  async function launch() {
    const environment = { ...process.env }
    delete environment.ELECTRON_RUN_AS_NODE
    application = await launchDesktop({
      args: [resolve('out/main/index.js')],
      env: { ...environment, COHORT_DATA_DIR: data, COHORT_PROJECT_DIR: source },
    })
    const page = await application.firstWindow()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    return page
  }
  try {
    await mkdir(source)
    const git = async (...args: string[]) =>
      execute('git', [...(await gitArguments(source)), ...args], {
        cwd: source,
        env: gitEnvironment(),
      })
    await git('init', '--quiet', '--initial-branch=main')
    await writeFile(join(source, 'fixture.txt'), 'Synthetic tool settings fixture.\n')
    await git('add', 'fixture.txt')
    await git(
      '-c',
      'user.name=Cohort UI',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Create UI fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
    )
    let page = await launch()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    await openSettings(page, 'repository')
    const panel = page.locator('.team-panel')
    await openTeamSettings(panel)
    await expect(
      panel.getByRole('heading', { name: 'Tool permissions', exact: true }),
    ).toBeVisible()
    for (const provider of ['filesystem', 'fetch', 'git', 'github'])
      await panel.getByLabel(provider, { exact: true }).uncheck()
    await panel.locator('summary').filter({ hasText: 'Per-tool overrides' }).click()
    await panel.getByLabel('Permission for builtin/shell', { exact: true }).selectOption('ask_once')
    await panel.getByLabel('Tool ID', { exact: true }).fill('github/pull_request_read')
    await panel.getByRole('button', { name: 'Add tool override', exact: true }).click()
    await panel
      .getByLabel('Permission for github/pull_request_read', { exact: true })
      .selectOption('auto')
    await panel.getByRole('button', { name: 'Add MCP', exact: true }).click()
    await panel.getByLabel('Plugin name', { exact: true }).fill('Fixture HTTP')
    await panel.getByLabel('MCP transport', { exact: true }).selectOption('http')
    await panel.getByLabel('MCP URL', { exact: true }).fill('https://example.invalid/mcp')
    await panel.getByRole('button', { name: 'Add header reference', exact: true }).click()
    const header = panel.getByLabel('Header name', { exact: true })
    await header.fill('X-')
    await header.pressSequentially('Fixture-Auth')
    await expect(header).toHaveValue('X-Fixture-Auth')
    await panel
      .getByLabel('Environment variable for X-Fixture-Auth', { exact: true })
      .fill('COHORT_FIXTURE_AUTHORIZATION')
    await expect(
      panel.getByRole('checkbox', {
        name: 'I trust this Plugin configuration to execute code and access services.',
        exact: true,
      }),
    ).toHaveCount(0)
    await panel.getByRole('button', { name: 'Save Team', exact: true }).click()
    await expect
      .poll(
        async () => (await page.evaluate(() => window.cohort.bootstrap())).projects[0]?.team.tools,
      )
      .toEqual({
        builtins: ['shell'],
        permissions: { 'builtin/shell': 'ask_once', 'github/pull_request_read': 'auto' },
      })
    const snapshot = await page.evaluate(() => window.cohort.bootstrap())
    const project = snapshot.projects[0]!
    const discussion = snapshot.discussions
      .filter((entry) => entry.projectId === project.id)
      .at(-1)!
    const discussionTitle = 'Tool permissions fixture'
    await page.evaluate(
      ({ id, title }) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId: id,
          title,
        }),
      { id: discussion.id, title: discussionTitle },
    )
    expect(project.team.plugins[0]).toMatchObject({
      headerEnvironment: { 'X-Fixture-Auth': 'COHORT_FIXTURE_AUTHORIZATION' },
    })
    const sessionId = toolSessionId(project.id, discussion.id)
    const grants = new ToolGrantStore(new StoragePaths(data))
    const identity = toolIdentity(shellTool())
    const state = await grants.inspect(sessionId, 'builtin/shell', identity)
    await grants.approve(sessionId, 'builtin/shell', identity, state.revision)
    const projectSession = toolProjectId(project.id)
    await grants.approve(projectSession, 'builtin/shell', identity, 0)
    await grants.approve(projectSession, 'fixture/lookup', 'fixture-project-tool', 0)
    await application!.close()
    application = undefined
    page = await launch()
    expect((await grants.inspect(sessionId, 'builtin/shell', identity)).approved).toBe(true)
    expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.tools).toEqual(
      project.team.tools,
    )
    await page
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: discussionTitle, exact: true })
      .click()
    const nativeWindow = await application!.browserWindow(page)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await page.getByRole('button', { name: 'Tool permissions: Manual', exact: true }).click()
    let permissions = page.getByRole('dialog', { name: 'Tool permissions', exact: true })
    await expect(permissions).toBeInViewport({ ratio: 1 })
    await expect(
      permissions.getByRole('button', { name: 'Close Tool permissions', exact: true }),
    ).toHaveCount(0)
    await expect(permissions.locator('.tool-permissions-content > p')).toHaveCount(0)
    await expect(
      permissions.getByLabel('Permission mode', { exact: true }),
    ).toHaveAccessibleDescription('')
    await expect(permissions.getByRole('region', { name: 'Discussion tool grants' })).toContainText(
      'builtin/shell',
    )
    await expect(permissions.getByRole('region', { name: 'Project tool grants' })).toContainText(
      'builtin/shell',
    )
    await permissions.getByLabel('Permission mode', { exact: true }).selectOption('allow_all')
    await expect(
      page.getByRole('button', { name: 'Tool permissions: Allow all', exact: true }),
    ).toBeVisible()
    await expect(permissions).toContainText('Deny rules and disabled tools still apply')
    await expect(
      permissions.getByLabel('Permission mode', { exact: true }),
    ).toHaveAccessibleDescription(/not an OS sandbox/)
    await page.screenshot({ path: test.info().outputPath('tool-permissions.png') })
    await page.locator('.conversation-scroll').click({ position: { x: 24, y: 24 } })
    await expect(permissions).toBeHidden()
    await application!.close()
    application = undefined
    page = await launch()
    await page
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: discussionTitle, exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Tool permissions: Allow all', exact: true }),
    ).toBeVisible()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    await page.getByRole('button', { name: 'Tool permissions: Manual', exact: true }).click()
    permissions = page.getByRole('dialog', { name: 'Tool permissions', exact: true })
    await expect(permissions.getByRole('region', { name: 'Discussion tool grants' })).toContainText(
      'No saved tool grants.',
    )
    await expect(
      permissions.getByRole('button', { name: 'Reset discussion permissions', exact: true }),
    ).toHaveCount(0)
    const revokeShell = permissions.getByRole('button', {
      name: 'Revoke project approval for builtin/shell',
      exact: true,
    })
    await revokeShell.click()
    // Let the host finish its atomic replacement before this process opens the grants file.
    await expect(revokeShell).toHaveCount(0)
    expect((await grants.inspect(projectSession, 'builtin/shell', identity)).approved).toBe(false)
    await expect(permissions.getByRole('region', { name: 'Project tool grants' })).toContainText(
      'fixture/lookup',
    )
    await permissions
      .getByRole('button', { name: 'Revoke all project tool grants', exact: true })
      .click()
    await expect(permissions.getByRole('region', { name: 'Project tool grants' })).toContainText(
      'No saved tool grants.',
    )
    await expect(
      permissions.getByRole('button', { name: 'Revoke all project tool grants', exact: true }),
    ).toHaveCount(0)
    expect(
      (await grants.inspect(projectSession, 'fixture/lookup', 'fixture-project-tool')).approved,
    ).toBe(false)
    await page.locator('.conversation-scroll').click({ position: { x: 24, y: 24 } })
    await expect(permissions).toBeHidden()
    await page
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: discussionTitle, exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Tool permissions: Allow all', exact: true }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Tool permissions: Allow all', exact: true }).click()
    await permissions
      .getByRole('button', { name: 'Reset discussion permissions', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Tool permissions: Manual', exact: true }),
    ).toBeVisible()
    expect((await grants.inspect(sessionId, 'builtin/shell', identity)).approved).toBe(false)
    expect(errors).toEqual([])
  } finally {
    await application?.close()
    await rm(root, { recursive: true, force: true })
  }
})
