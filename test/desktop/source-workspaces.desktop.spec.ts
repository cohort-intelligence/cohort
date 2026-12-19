import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { colorChannels } from '../support/color-contrast'
import { setAppearance } from '../support/settings'
import { openWorkbenchFile, openWorkspaceTool } from '../support/workbench'

const execute = promisify(execFile)
test.describe.configure({ mode: 'serial' })
let directory: string
let project: string
let data: string
let application: ElectronApplication | undefined
let page: Page
let projectId: string
let linked: string
let existing: string
const rendererErrors: string[] = []

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute(
    'git',
    [...(await gitArguments(root)), '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, env: gitEnvironment() },
  )
  return stdout.trim()
}

async function launch(path = project): Promise<void> {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  application = await electron.launch({
    args: [resolve('out/main/index.js')],
    env: { ...env, COHORT_DATA_DIR: data, COHORT_PROJECT_DIR: path },
  })
  page = await application.firstWindow()
  page.on('pageerror', (error) => rendererErrors.push(error.message))
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator('.workspace-header')).toBeVisible()
}

function workspaceControl() {
  return page
    .locator('.workspace-header')
    .getByRole('button', { name: 'Choose source workspace', exact: true })
}

async function picker() {
  const control = workspaceControl()
  await expect(control).toBeVisible()
  await control.click()
  const dialog = page.getByRole('dialog', { name: 'Source workspace', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

test.beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'cohort-source-workspaces-')))
  project = join(directory, 'project')
  data = join(directory, 'app-data')
  linked = join(directory, 'worktrees', 'linked folder')
  existing = join(directory, 'worktrees', 'existing branch')
  await mkdir(project)
  await git(project, 'init', '--initial-branch=main', '--quiet')
  await writeFile(join(project, 'feature.ts'), 'export const status = "open"\n')
  await writeFile(join(project, '.gitignore'), '.env\nnode_modules/\n')
  await git(project, 'add', '.')
  await git(
    project,
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Desktop fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  await git(project, 'branch', 'topic')
  const nested = join(project, 'nested', 'folder')
  await mkdir(nested, { recursive: true })
  await launch(nested)
  projectId = (await page.evaluate(() => window.cohort.bootstrap())).activeProjectId!
})

test.afterAll(async () => {
  if (application) await application.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

test('creates a local branch without checkout and switches the original folder from the UI', async () => {
  await expect(page.getByRole('region', { name: 'Project startup', exact: true })).toBeVisible()
  await expect(workspaceControl()).toHaveCount(0)
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.path).toBe(project)
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect(workspaceControl()).toBeVisible()
  await expect(page.locator('.workspace-header .header-title > .muted')).toHaveCount(0)
  const draft = page.getByRole('textbox', { name: 'Message', exact: true })
  await draft.fill('Keep this draft when switching branches')
  const conversation = page.locator('.conversation-scroll')
  await conversation.evaluate((element) => {
    element.setAttribute('data-branch-navigation', 'retained')
  })
  await expect(workspaceControl()).toBeVisible()
  await page.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
  let dialog = await picker()
  await expect(
    dialog.getByText(/Uncommitted changes stay intact|Running Agents keep their own directories/),
  ).toHaveCount(0)
  await expect(dialog.locator('.section-heading').getByRole('button')).toHaveCount(0)
  const chooseTab = dialog.getByRole('tab', { name: 'Choose workspace', exact: true })
  await expect(chooseTab).toBeFocused()
  await page.keyboard.press('End')
  await expect(dialog.getByRole('tab', { name: 'New worktree', selected: true })).toBeFocused()
  await expect(dialog.getByRole('tabpanel', { name: 'New worktree' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(chooseTab).toBeFocused()
  await expect(chooseTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('combobox', { name: 'Working directory' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Use local branch', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(workspaceControl()).toBeFocused()
  dialog = await picker()
  const branchTab = dialog.getByRole('tab', { name: 'New branch', exact: true })
  await branchTab.click()
  await expect(branchTab).toHaveAttribute('aria-selected', 'true')
  await dialog.getByRole('combobox', { name: 'Base', exact: true }).selectOption('branch:main')
  const branchName = dialog.getByLabel('New branch name', { exact: true })
  await branchName.fill('branch-only')
  await branchTab.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await expect(branchName).toHaveValue('branch-only')
  await dialog.getByRole('button', { name: 'Create branch', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(project, 'branch', '--show-current')).toBe('main')
  expect(await git(project, 'rev-parse', 'branch-only')).toBe(
    await git(project, 'rev-parse', 'main'),
  )
  dialog = await picker()
  await dialog.getByRole('combobox', { name: 'Branch in local folder' }).selectOption('topic')
  await dialog.getByRole('button', { name: 'Use local branch', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(project, 'branch', '--show-current')).toBe('topic')
  await expect(workspaceControl()).toContainText('topic')
  await expect(draft).toHaveValue('Keep this draft when switching branches')
  await expect(conversation).toHaveAttribute('data-branch-navigation', 'retained')
  await openWorkspaceTool(page, 'Git Diffs')
  await expect(workspaceControl()).toBeVisible()
  await expect(
    page
      .locator('.git-context-bar')
      .getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toBeVisible()
})

test('creates and enters a worktree from committed HEAD while retaining project and discussion identity', async () => {
  await page.getByRole('button', { name: 'Expand project navigation', exact: true }).click()
  await writeFile(join(project, 'feature.ts'), 'export const status = "dirty original"\n')
  await writeFile(join(project, 'notes.txt'), 'private untracked notes')
  await writeFile(join(project, '.env'), 'LOCAL_ONLY=keep\n')
  await openWorkspaceTool(page, 'Files')
  await page.getByRole('button', { name: 'Refresh files', exact: true }).click()
  await openWorkbenchFile(page, 'feature.ts')
  await expect(page.locator('.workbench-source')).toContainText('dirty original')
  const dialog = await picker()
  await dialog.getByRole('tab', { name: 'New worktree', exact: true }).click()
  await dialog
    .getByRole('combobox', { name: 'Base', exact: true })
    .selectOption(`worktree:${project}`)
  await dialog.getByLabel('New branch name', { exact: true }).fill('feature/linked')
  await dialog.getByLabel('New worktree directory').fill(linked)
  await dialog.getByRole('button', { name: 'Create worktree', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.projects).toHaveLength(1)
  expect(snapshot.activeProjectId).toBe(projectId)
  expect(snapshot.projects[0]!.workspace?.path).toBe(linked)
  expect(snapshot.discussions[0]!.projectId).toBe(projectId)
  expect(await readFile(join(linked, 'feature.ts'), 'utf8')).toContain('"open"')
  expect(
    snapshot.projects[0]!.files.some((file) => file.path === 'notes.txt' || file.path === '.env'),
  ).toBe(false)
  expect(await readFile(join(project, 'feature.ts'), 'utf8')).toContain('dirty original')
  await expect(workspaceControl()).toContainText('Worktree')
  const file = await page.evaluate(async (id) => {
    const context = await window.cohort.workbenchContext(id)
    return window.cohort.readWorkbenchFile(context.scope, 'feature.ts')
  }, projectId)
  expect(file.file.content).toContain('"open"')
  await openWorkspaceTool(page, 'Files')
  await openWorkbenchFile(page, 'feature.ts')
  await expect(page.locator('.workbench-source')).toContainText('"open"')
  await expect(page.locator('.workbench-source')).not.toContainText('dirty original')
  await expect(page.getByRole('treeitem', { name: 'notes.txt', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Close Files tab', exact: true }).click()
})

test('creates and checks out a branch in the selected worktree without changing the original folder', async () => {
  const dialog = await picker()
  await dialog.getByRole('tab', { name: 'New branch', exact: true }).click()
  await dialog
    .getByRole('combobox', { name: 'Base', exact: true })
    .selectOption(`worktree:${linked}`)
  await dialog.getByLabel('New branch name', { exact: true }).fill('feature/fork')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Create and switch', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(linked, 'branch', '--show-current')).toBe('feature/fork')
  expect(await git(project, 'branch', '--show-current')).toBe('topic')
})

test('preserves non-conflicting dirty changes automatically, offers Force checkout vs Close on conflict, and opens occupied branches', async () => {
  let dialog = await picker()
  await dialog
    .getByRole('combobox', { name: 'Working directory', exact: true })
    .selectOption(project)
  await dialog.getByRole('combobox', { name: 'Branch in local folder' }).selectOption('branch-only')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Use local branch', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(project, 'branch', '--show-current')).toBe('branch-only')
  expect(await readFile(join(project, 'feature.ts'), 'utf8')).toContain('dirty original')
  expect(await readFile(join(project, '.env'), 'utf8')).toBe('LOCAL_ONLY=keep\n')

  await git(project, 'add', 'feature.ts')
  await git(
    project,
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Commit branch-only feature change',
  )
  await writeFile(join(project, 'feature.ts'), 'export const status = "conflicting edit"\n')

  dialog = await picker()
  await dialog.getByRole('combobox', { name: 'Branch in local folder' }).selectOption('main')
  await dialog.getByRole('button', { name: 'Use local branch', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText(
    'Conflicting local changes prevented checkout',
  )
  await expect(dialog.getByRole('button', { name: 'Force checkout', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.locator('.error-banner')).toHaveCount(0)
  expect(await git(project, 'branch', '--show-current')).toBe('branch-only')
  expect(await readFile(join(project, 'feature.ts'), 'utf8')).toContain('conflicting edit')

  dialog = await picker()
  await dialog.getByRole('combobox', { name: 'Branch in local folder' }).selectOption('main')
  await dialog.getByRole('button', { name: 'Use local branch', exact: true }).click()
  await dialog.getByRole('button', { name: 'Force checkout', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(project, 'branch', '--show-current')).toBe('main')
  expect(await readFile(join(project, 'feature.ts'), 'utf8')).toContain('"open"')
  expect(await readFile(join(project, '.env'), 'utf8')).toBe('LOCAL_ONLY=keep\n')
  await writeFile(join(project, 'feature.ts'), 'export const status = "dirty original"\n')

  dialog = await picker()
  await dialog
    .getByRole('combobox', { name: 'Branch in local folder' })
    .selectOption('feature/fork')
  await expect(dialog.getByText(/This branch is checked out at/)).toContainText(linked)
  await dialog.getByRole('button', { name: 'Open existing worktree', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.workspace?.path).toBe(
    linked,
  )
  expect(await git(project, 'branch', '--show-current')).toBe('main')
})

test('adds a worktree for an available existing branch and reports creation failures without changing selection', async () => {
  let dialog = await picker()
  await dialog.getByRole('tab', { name: 'New worktree', exact: true }).click()
  await dialog.getByRole('checkbox', { name: /Use an existing branch/ }).check()
  await dialog.getByRole('combobox', { name: 'Base', exact: true }).selectOption('branch:topic')
  await dialog.getByLabel('New worktree directory').fill(existing)
  await dialog.getByRole('button', { name: 'Create worktree', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(existing, 'branch', '--show-current')).toBe('topic')
  dialog = await picker()
  await dialog.getByRole('tab', { name: 'New worktree', exact: true }).click()
  await dialog.getByLabel('New branch name', { exact: true }).fill('must-not-be-created')
  await dialog.getByLabel('New worktree directory').fill(project)
  await dialog.getByRole('button', { name: 'Create worktree', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('destination already exists')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.workspace?.path).toBe(
    existing,
  )
  expect(await git(project, 'branch', '--list', 'must-not-be-created')).toBe('')
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(workspaceControl()).toBeVisible()
})

test('retains the selected directory and shared project history across desktop restart', async () => {
  await application!.close()
  application = undefined
  await launch()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.projects).toHaveLength(1)
  expect(snapshot.activeProjectId).toBe(projectId)
  expect(snapshot.projects[0]!.workspace?.path).toBe(existing)
  expect(snapshot.discussions[0]!.projectId).toBe(projectId)
  expect(rendererErrors).toEqual([])
})

test('recovers explicitly from a removed worktree without checking out a stale local branch', async () => {
  await rm(existing, { recursive: true, force: true })
  await git(project, 'switch', 'main')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(workspaceControl()).toContainText('Unavailable')
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.workspace?.path).toBe(
    existing,
  )
  const dialog = await picker()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog
    .getByRole('combobox', { name: 'Working directory', exact: true })
    .selectOption(project)
  await dialog
    .getByRole('button', { name: 'Open local folder without checkout', exact: true })
    .click()
  await expect(dialog).not.toBeVisible()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.projects[0]!.workspace).toMatchObject({ path: project, branch: 'main' })
  expect(snapshot.projects[0]!.scanError).toBeNull()
  expect(await git(project, 'branch', '--show-current')).toBe('main')
  expect(await readFile(join(project, 'feature.ts'), 'utf8')).toContain('dirty original')
})

test('creates and switches to a new branch while a Terminal is running in the directory', async () => {
  const window = await application!.browserWindow(page)
  await window.evaluate((win) => win.setContentSize(1440, 900))
  await openWorkspaceTool(page, 'Terminal')
  const host = page.locator('.terminal-host:visible')
  await expect(host).toHaveAttribute('data-terminal-status', 'running')
  const pid = await host.getAttribute('data-terminal-pid')
  expect(Number(pid)).toBeGreaterThan(0)

  const dialog = await picker()
  await dialog.getByRole('tab', { name: 'New branch', exact: true }).click()
  await dialog.getByLabel('New branch name', { exact: true }).fill('feature/with-terminal')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Create and switch', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(project, 'branch', '--show-current')).toBe('feature/with-terminal')
  await expect(workspaceControl()).toContainText('feature/with-terminal')
  await page.getByRole('tab', { name: /^Terminal/ }).click()
  await expect(host).toHaveAttribute('data-terminal-status', 'running')
  await expect(host).toHaveAttribute('data-terminal-pid', pid!)

  await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Stop and close', exact: true })
    .click()
  await expect(page.locator('.terminal-host')).toHaveCount(0)
})

test('workspace tabs use acrylic in both themes and switch to a solid surface on request', async ({}, info) => {
  const window = await application!.browserWindow(page)
  await window.evaluate((win) => win.setContentSize(900, 650))
  await page.getByRole('button', { name: 'Hide workspace tools', exact: true }).click()
  await expect(workspaceControl()).toBeVisible()
  const media = await page.context().newCDPSession(page)
  const emulateTransparency = (value: 'no-preference' | 'reduce') =>
    media.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-transparency', value },
        { name: 'prefers-contrast', value: 'no-preference' },
        { name: 'forced-colors', value: 'none' },
      ],
    })
  try {
    for (const theme of ['light', 'dark']) {
      await emulateTransparency('no-preference')
      await setAppearance(page, theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const dialog = await picker()
      const tabs = dialog.getByRole('tablist', { name: 'Workspace actions' })
      const surface = dialog.locator('.source-workspace-surface')
      await expect(surface.getByRole('tablist')).toBeVisible()
      const panel = surface.getByRole('tabpanel', { name: 'Choose workspace' })
      await expect(panel).toBeVisible()
      for (const select of await panel.getByRole('combobox').all())
        await expect(select).toHaveCSS('padding-inline-end', '16px')
      const readAlpha = async () => {
        const color = await surface.evaluate((element) => getComputedStyle(element).backgroundColor)
        return colorChannels(color)[3] ?? 1
      }
      await expect.poll(readAlpha).toBeLessThan(1)
      await expect(surface).not.toHaveCSS('backdrop-filter', 'none')
      await expect.poll(() => tabs.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await dialog.screenshot({ path: info.outputPath(`01-choose-workspace-${theme}.png`) })
      if (theme === 'dark') {
        await page.keyboard.press('ArrowRight')
        await expect(dialog.getByRole('tabpanel', { name: 'New branch' })).toBeVisible()
        await dialog.screenshot({ path: info.outputPath('02-new-branch-dark.png') })
        await page.keyboard.press('ArrowRight')
        await expect(dialog.getByRole('tabpanel', { name: 'New worktree' })).toBeVisible()
        await dialog.screenshot({ path: info.outputPath('03-new-worktree-dark.png') })
      }

      await emulateTransparency('reduce')
      await expect.poll(readAlpha).toBe(1)
      await expect(surface).toHaveCSS('backdrop-filter', 'none')
      if (theme === 'dark')
        await dialog.screenshot({ path: info.outputPath('04-solid-fallback-dark.png') })
      await page.keyboard.press('Escape')
      await expect(dialog).not.toBeVisible()
      await expect(workspaceControl()).toBeFocused()
    }
  } finally {
    await media.detach()
  }
})
