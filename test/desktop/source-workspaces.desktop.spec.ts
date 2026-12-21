import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { launchDesktop } from '../support/desktop'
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
  application = await launchDesktop({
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
  await expect(dialog.locator('.source-workspace-header').getByRole('button')).toHaveCount(0)
  await expect(dialog.getByText('Uncommitted changes stay intact', { exact: false })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Choose workspace', exact: true })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Use local branch', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(workspaceControl()).toBeFocused()
  dialog = await picker()
  await dialog.getByRole('button', { name: 'New branch', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'New branch', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await dialog.getByRole('combobox', { name: 'Base', exact: true }).selectOption('branch:main')
  await dialog.getByLabel('New branch name', { exact: true }).fill('branch-only')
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
  await dialog.getByRole('button', { name: 'New worktree', exact: true }).click()
  await expect(
    dialog.getByRole('checkbox', { name: 'Use an existing branch', exact: true }),
  ).toBeVisible()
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
  await dialog.getByRole('button', { name: 'New branch', exact: true }).click()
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
  await dialog.getByRole('button', { name: 'New worktree', exact: true }).click()
  await dialog.getByRole('checkbox', { name: /Use an existing branch/ }).check()
  await dialog.getByRole('combobox', { name: 'Base', exact: true }).selectOption('branch:topic')
  await dialog.getByLabel('New worktree directory').fill(existing)
  await dialog.getByRole('button', { name: 'Create worktree', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(await git(existing, 'branch', '--show-current')).toBe('topic')
  dialog = await picker()
  await dialog.getByRole('button', { name: 'New worktree', exact: true }).click()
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
  await dialog.getByRole('button', { name: 'New branch', exact: true }).click()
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

test('switches among the three workspace forms in a narrow window in both themes', async ({}, info) => {
  const window = await application!.browserWindow(page)
  await window.evaluate((win) => win.setContentSize(900, 650))
  await page.getByRole('button', { name: 'Hide workspace tools', exact: true }).click()
  const media = await page.context().newCDPSession(page)
  try {
    await media.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-transparency', value: 'no-preference' },
        { name: 'prefers-contrast', value: 'no-preference' },
        { name: 'forced-colors', value: 'none' },
      ],
    })
    for (const theme of ['light', 'dark']) {
      await setAppearance(page, theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const dialog = await picker()
      const actions = dialog.getByRole('navigation', { name: 'Workspace actions' })
      await expect(actions.getByRole('button')).toHaveCount(3)
      const widths: number[] = []
      for (const option of await actions.getByRole('button').all()) {
        await expect(option).toBeInViewport({ ratio: 1 })
        widths.push((await option.boundingBox())!.width)
      }
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1)

      for (const [label, role, field, submit, capture] of [
        [
          'Choose workspace',
          'combobox',
          'Working directory',
          'Use local branch',
          '01-choose-workspace',
        ],
        ['New branch', 'textbox', 'New branch name', 'Create and switch', '02-new-branch'],
        ['New worktree', 'textbox', 'New worktree directory', 'Create worktree', '03-new-worktree'],
      ] as const) {
        const action = actions.getByRole('button', { name: label, exact: true })
        if (label !== 'Choose workspace') {
          await page.keyboard.press('Tab')
          await expect(action).toBeFocused()
          await page.keyboard.press('Space')
        }
        await expect(action).toHaveAttribute('aria-pressed', 'true')
        await expect(actions.getByRole('button', { pressed: true })).toHaveCount(1)
        await expect(dialog.getByRole(role, { name: field, exact: true })).toBeInViewport({
          ratio: 1,
        })
        await expect(dialog.getByRole('button', { name: submit, exact: true })).toBeInViewport({
          ratio: 1,
        })
        if (label === 'New branch') {
          const baseLabel = dialog.locator('label').filter({
            has: page.getByRole('combobox', { name: 'Base', exact: true }),
          })
          const labelFontSize = await baseLabel.evaluate(
            (element) => getComputedStyle(element).fontSize,
          )
          await expect(dialog.getByText(/^Starts at HEAD\b/)).toHaveCSS('font-size', labelFontSize)
        }
        await dialog.screenshot({ path: info.outputPath(`${capture}-${theme}.png`) })
      }

      await actions.getByRole('button', { name: 'Choose workspace', exact: true }).click()
      for (const name of ['Working directory', 'Branch in local folder']) {
        const select = dialog.getByRole('combobox', { name, exact: true })
        await expect(select).toHaveCSS('appearance', 'base-select')
        await expect(select).toHaveCSS('padding-inline-end', '16px')
        await select.focus()
        await page.keyboard.press('Space')
        await expect(dialog.locator('select:open')).toHaveCount(1)
        await page.keyboard.press('Escape')
        await expect(dialog.locator('select:open')).toHaveCount(0)
        await expect(select).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await expect(dialog).not.toBeVisible()
      await expect(workspaceControl()).toBeFocused()
    }
  } finally {
    await media.detach()
  }
})
