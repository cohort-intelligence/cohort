import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { test } from '../support/feedback-test'
import { setAppearance } from '../support/settings'
import { openWorkspaceTool } from '../support/workbench'

const execute = promisify(execFile)

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute(
    'git',
    [...(await gitArguments(root)), '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, env: gitEnvironment() },
  )
  return stdout.trim()
}

async function createRepo(root: string): Promise<string> {
  await mkdir(root, { recursive: true })
  await git(root, 'init', '--initial-branch=main', '--quiet')
  await writeFile(join(root, 'README.md'), '# Startup fixture\n')
  await git(root, 'add', '.')
  await git(
    root,
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '-m',
    'Initial commit',
  )
  return root
}

async function openProjectFolder(application: ElectronApplication, page: Page, root: string) {
  await application.evaluate(({ dialog }, target) => {
    Reflect.set(globalThis, 'originalStartupOpenDialog', dialog.showOpenDialog)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
  }, root)
  try {
    await page.evaluate(() => window.cohort.openProject())
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = Reflect.get(globalThis, 'originalStartupOpenDialog')
      Reflect.deleteProperty(globalThis, 'originalStartupOpenDialog')
    })
  }
}

test('Recent skips startup for a worktree and a plain folder without discussions', async ({
  application,
  directory,
}, info) => {
  const page = await application.firstWindow()
  const repo = await createRepo(join(directory, 'atlas'))
  const linked = join(directory, 'atlas-search')
  await git(repo, 'worktree', 'add', '-b', 'feat/search', linked)
  const plain = join(directory, 'notes')
  await mkdir(plain)
  const startup = page.getByRole('region', { name: 'Project startup' })
  const recent = page.getByRole('region', { name: 'Recent workspaces' })
  const project = page.getByRole('button', { name: 'Project', exact: true })
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
  await setAppearance(page, 'dark')
  for (const folder of [repo, linked, plain]) {
    await openProjectFolder(application, page, folder)
    await expect(startup).toBeVisible()
  }
  await project.click()
  await expect(recent.getByText('Folder', { exact: true })).toBeVisible()
  await expect(recent.getByText('main', { exact: true })).toBeVisible()
  await expect(recent.getByText('feat/search', { exact: true })).toBeVisible()
  await capture('01-recent-dark.png')
  await git(linked, 'switch', '-c', 'feat/refine-search')
  await recent.getByRole('button', { name: 'Open atlas-search worktree' }).click()
  await expect(page.locator('.composer textarea')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose source workspace' })).toContainText(
    'feat/refine-search',
  )
  await expect(startup).toHaveCount(0)
  await capture('02-worktree-dark.png')
  await setAppearance(page, 'light')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(900, 760)
  })
  await project.click()
  await expect(recent.getByText('feat/refine-search', { exact: true })).toBeVisible()
  await capture('03-recent-light.png')
  await recent.getByRole('button', { name: 'Open notes', exact: true }).click()
  await expect(recent).toBeHidden()
  await expect(page.locator('.header-folder')).toHaveText('notes')
  await expect(page.locator('.composer textarea')).toBeVisible()
  await expect(startup).toHaveCount(0)
  await capture('04-folder-light.png')
})

test('Recent restores separate discussion selections in a checkout and worktree after reload', async ({
  application,
  directory,
}, info) => {
  const page = await application.firstWindow()
  const repo = await createRepo(join(directory, 'atlas'))
  const linked = join(directory, 'atlas-search')
  await git(repo, 'worktree', 'add', '-b', 'feat/search', linked)
  const current = page.locator('.discussion-row[aria-current="page"]')
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
  const rename = async (title: string) => {
    await current.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename discussion', exact: true }).click()
    await page.getByRole('textbox', { name: 'Topic title' }).fill(title)
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
    await expect(current).toHaveText(title)
  }
  const resume = async (name: string) => {
    await page.getByRole('button', { name: 'Project', exact: true }).click()
    const entry = page.getByRole('button', { name, exact: true })
    await entry.focus()
    await entry.press('Enter')
    await expect(page.getByRole('region', { name: 'Recent workspaces' })).toBeHidden()
  }
  await setAppearance(page, 'dark')
  await openProjectFolder(application, page, repo)
  await openProjectFolder(application, page, linked)
  await resume('Open atlas')
  await rename('Release plan')
  await capture('05-primary.png')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
  })
  await openWorkspaceTool(page, 'Files')
  await page.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
  await expect(page.locator('.composer textarea')).toBeHidden()
  await resume('Open atlas')
  await expect(page.locator('.composer textarea')).toBeVisible()
  await expect(page.locator('.workbench-files')).toBeVisible()
  await resume('Open atlas-search worktree')
  await expect(current).toHaveText('Release plan')
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect(current).toHaveText('tab')
  await rename('Search ranking')
  await capture('06-search.png')
  await page.reload()
  await expect(current).toHaveText('Search ranking')
  await setAppearance(page, 'light')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(900, 760)
  })
  await resume('Open atlas')
  await expect(current).toHaveText('Release plan')
  await expect(page.locator('.discussion-row')).toHaveCount(2)
  await expect(page.locator('.composer textarea')).toBeVisible()
  await capture('07-primary-restored.png')
  await resume('Open atlas-search worktree')
  await expect(current).toHaveText('Search ranking')
  await expect(page.locator('.discussion-row')).toHaveCount(2)
  await capture('08-search-restored.png')
})

test('Project startup guides Git init for plain folders and inline worktree/branch setup for repositories', async ({
  application,
  directory,
}, info) => {
  const page = await application.firstWindow()
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
  })
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })

  await setAppearance(page, 'dark')

  // 1. Plain non-Git folder -> offers Initialize Git repository without auto-commit
  const plainFolder = join(directory, 'scratch-folder')
  await mkdir(plainFolder)
  await writeFile(join(plainFolder, 'README.md'), '# Scratch\n')
  await openProjectFolder(application, page, plainFolder)

  const startup = page.getByRole('region', { name: 'Project startup', exact: true })
  const headerTitle = page.locator('.workspace-header .header-title')
  await expect(startup.getByRole('heading', { name: 'scratch-folder', exact: true })).toBeVisible()
  await expect(headerTitle.locator('.header-folder')).toHaveText('scratch-folder')
  await expect(
    page.locator('.workspace-header').getByRole('button', { name: 'Choose source workspace' }),
  ).toHaveCount(0)
  await expect(startup.getByText('Not a Git repository', { exact: true })).toBeVisible()
  const initButton = startup.getByRole('button', {
    name: 'Initialize Git repository',
    exact: true,
  })
  await expect(initButton).toBeVisible()
  await capture('01-startup-non-git-dark.png')

  await initButton.click()
  await expect(startup.getByText(/Git repository initialized/)).toBeVisible()
  await expect(startup.getByRole('button', { name: /Create a new worktree/ })).toBeDisabled()
  await expect(startup.getByRole('button', { name: /Start here/ })).toBeEnabled()
  expect(await git(plainFolder, 'status', '--porcelain')).toContain('?? README.md')
  await capture('02-startup-after-git-init-dark.png')

  // 2. Dirty Git repo on main -> recommends Create a new worktree with inline form
  const dirtyRepo = await createRepo(join(directory, 'dirty-repo'))
  await writeFile(join(dirtyRepo, 'README.md'), '# Dirty main change\n')
  await openProjectFolder(application, page, dirtyRepo)

  await expect(startup.getByText('1 uncommitted change', { exact: true })).toBeVisible()
  await expect(headerTitle.locator('.header-folder')).toHaveText('dirty-repo')
  const worktreeCard = startup.getByRole('button', { name: /Create a new worktree/ })
  await expect(worktreeCard).toContainText('Recommended')
  await capture('03-startup-dirty-repo-dark.png')

  await worktreeCard.click()
  await expect(worktreeCard).toHaveAttribute('aria-expanded', 'true')
  const branchInput = startup.getByRole('textbox', { name: 'New branch name', exact: true })
  await branchInput.fill('feat/isolated-startup')
  const destination = join(directory, 'startup-wt')
  await startup
    .getByRole('textbox', { name: 'New worktree directory', exact: true })
    .fill(destination)
  await capture('04-startup-worktree-inline-form-dark.png')

  await startup.getByRole('button', { name: 'Create worktree & start', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toContainText('feat/isolated-startup')
  await expect(
    page.getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toContainText('Worktree')

  // 3. Clean Git repo on main -> recommends Create a new branch, verified in light narrow window
  const cleanRepo = await createRepo(join(directory, 'clean-repo'))
  await setAppearance(page, 'light')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(900, 760)
  })
  await openProjectFolder(application, page, cleanRepo)

  const branchCard = startup.getByRole('button', { name: /Create a new branch/ })
  await expect(branchCard).toContainText('Recommended')
  expect(await startup.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await capture('05-startup-clean-repo-light-narrow.png')

  await branchCard.click()
  await startup
    .getByRole('textbox', { name: 'New branch name', exact: true })
    .fill('feat/clean-branch')
  await capture('06-startup-branch-inline-form-light-narrow.png')

  await startup.getByRole('button', { name: 'Create branch & start', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Choose source workspace', exact: true }),
  ).toContainText('feat/clean-branch')

  // 4. Startup focuses strictly on workspace choice; empty discussion shows light pill when no team yet,
  // and switches to quiet roster once a team exists.
  const teamRepo = await createRepo(join(directory, 'team-repo'))
  await openProjectFolder(application, page, teamRepo)
  await expect(startup.getByRole('button', { name: /Set up Agent Team/ })).toHaveCount(0)
  await startup.getByRole('button', { name: /Start here on main/ }).click()
  await expect(
    page.getByRole('heading', { name: 'What are we working on?', exact: true }),
  ).toBeVisible()
  const pill = page.getByRole('button', {
    name: 'Set up Agent Team for workspace: fill message draft',
    exact: true,
  })
  await expect(pill).toBeVisible()
  await setAppearance(page, 'dark')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
  })
  await capture('07-empty-discussion-no-team-dark.png')
  await pill.click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    /set up an Agent Team/i,
  )

  // Add a teammate, then open a new discussion -> setup pill hides and quiet team roster appears
  await page.evaluate(async () => {
    const state = await window.cohort.bootstrap()
    const project = state.projects.find((item) => item.id === state.activeProjectId)!
    await window.cohort.command({
      type: 'save-team',
      projectId: project.id,
      team: {
        ...project.team,
        members: [
          ...project.team.members,
          {
            id: 'reviewer-1',
            name: 'PR Reviewer',
            role: 'reviewer',
            prompt: 'Review diffs.',
            model: null,
            plugins: [],
          },
        ],
      },
    })
  })
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'What are we working on?', exact: true }),
  ).toBeVisible()
  await expect(pill).toHaveCount(0)
  await expect(page.getByText('Coordinator · PR Reviewer', { exact: true })).toBeVisible()
  const permTrigger = page
    .locator('.composer-toolbar')
    .getByRole('button', { name: 'Tool permissions: Manual', exact: true })
  await expect(permTrigger).toBeVisible()
  await capture('08-empty-discussion-team-ready-dark.png')
  await permTrigger.click()
  const permDialog = page.getByRole('dialog', { name: 'Tool permissions', exact: true })
  await expect(permDialog).toBeVisible()
  await capture('08b-composer-permissions-popover-dark.png')
  await permDialog
    .getByRole('combobox', { name: 'Permission mode', exact: true })
    .selectOption('allow_all')
  await page.keyboard.press('Escape')
  await expect(
    page
      .locator('.composer-toolbar')
      .getByRole('button', { name: 'Tool permissions: Allow all', exact: true }),
  ).toBeVisible()
  await capture('08c-composer-permissions-allow-all-dark.png')
  await setAppearance(page, 'light')
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(900, 760)
  })
  await capture('09-empty-discussion-team-ready-light-narrow.png')
})
