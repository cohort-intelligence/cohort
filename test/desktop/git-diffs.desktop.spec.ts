import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopBridge } from '../../src/shared/contracts/desktop'
import type { GitChange, GitMutation, GitSnapshot } from '../../src/shared/git-diffs'
import type {
  GitRemotePlan,
  GitRemoteRequest,
  GitRemoteResult,
  GitRemoteTarget,
} from '../../src/shared/git-remote'
import { workbenchPreferencesSchema } from '../../src/shared/workbench'
import { WORKBENCH_STORAGE_KEY } from '../../src/renderer/workbench/preferences'
import {
  fixtureWindow,
  application,
  git,
  initialStatus,
  interactionState,
  page,
  project,
  rendererErrors,
  setupWorkspaceSuite,
  sourceStatus,
  type AttachmentDialogFixture,
} from '../support/workspace-fixture'
import {
  addWorkspaceTool,
  expectWorkspaceTabsContained,
  openWorkspaceTool,
  resizeWorkbench,
} from '../support/workbench'
import { setAppearance } from '../support/settings'
import { openFolderPicker } from '../support/project-navigation'

setupWorkspaceSuite()

interface GitFixture {
  setGitState(
    projectId: string,
    value: {
      state?: GitSnapshot['state']
      staged?: GitChange[]
      changes?: GitChange[]
      branch?: string
      head?: string
    },
  ): void
  setGitFailure(message: string | null): void
  setGitRefreshFailure(message: string | null): void
  setGitRemoteResults(plan: GitRemotePlan, results: GitRemoteResult[]): void
  gitRemoteOperations(): GitRemoteRequest[]
  gitOperations(): GitMutation[]
  blockNextGitDiff(): void
  pendingGitDiff(): boolean
  failPendingGitDiff(): void
  setGitMutationBlocked(blocked: boolean): void
}

const captureDir = process.env.COHORT_REVIEW_SCREENSHOTS_DIR

async function captureGitStep(target: Page | Locator, filename: string): Promise<void> {
  if (!captureDir) return
  await mkdir(captureDir, { recursive: true })
  await target.screenshot({ path: join(captureDir, filename), animations: 'disabled' })
}

async function refreshGitProject(target: Page): Promise<void> {
  await target.evaluate(async () => {
    const snapshot = await window.cohort.bootstrap()
    await window.cohort.command({ type: 'refresh', projectId: snapshot.activeProjectId! })
  })
}

const change: GitChange = {
  path: 'src/a-very-long-folder-name/a-very-long-file-name.ts',
  previousPath: null,
  status: 'M',
  conflicted: false,
}

test('Git panel right-click stages and unstages, preserves the preview, and recovers from a real index lock', async () => {
  const edited = 'review-rules.ts'
  const preview = 'notes.txt'
  const lock = join(project, '.git', 'index.lock')
  let ownsLock = false
  await writeFile(join(project, edited), 'export const reviewMode = "focused"\n')
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await setAppearance(page, 'dark')
    await openWorkspaceTool(page, 'Git Diffs')
    await resizeWorkbench(page, 630)
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    const row = (group: string, file: string) =>
      pane.getByRole('button', { name: `View ${group} diff for ${file}`, exact: true })
    const changes = row('Changes', edited)
    const staged = row('Staged Changes', edited)
    const message = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    await message.fill('Review draft')
    await row('Changes', preview).click()
    await expect(pane.locator('.diff-row.added')).toContainText('Existing untracked work')
    await changes.click({ button: 'right' })
    await expect(row('Changes', preview)).toHaveAttribute('aria-pressed', 'true')
    await expect(pane.locator('.diff-row.added')).toContainText('Existing untracked work')
    const stage = page.getByRole('menuitem', { name: 'Stage Changes', exact: true })
    await expect(stage).toBeVisible()
    await captureGitStep(page, '01-stage-file-menu-dark.png')

    await writeFile(lock, 'Another Git operation owns this lock.\n', { flag: 'wx' })
    ownsLock = true
    await stage.click()
    const error = pane.getByRole('alert')
    await expect(error).toContainText('index.lock')
    await expect(staged).toHaveCount(0)
    await expect(message).toHaveValue('Review draft')
    await captureGitStep(page, '02-stage-index-lock-dark.png')
    await rm(lock)
    ownsLock = false
    await error.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(staged).toBeVisible()
    await expect(error).toHaveCount(0)
    await expect(pane.getByText('Staged review-rules.ts.', { exact: true })).toBeVisible()
    await expect(row('Changes', preview)).toHaveAttribute('aria-pressed', 'true')
    expect(await git('diff', '--cached', '--name-only')).toBe(`${edited}\n`)
    await captureGitStep(page, '03-stage-recovered-dark.png')

    await staged.click()
    await staged.click({ button: 'right' })
    const unstage = page.getByRole('menuitem', { name: 'Unstage Changes', exact: true })
    await expect(unstage).toBeVisible()
    await captureGitStep(page, '04-unstage-file-menu-dark.png')
    await page.keyboard.press('Escape')
    await staged.press('Shift+F10')
    await expect(unstage).toBeFocused()
    await unstage.press('Enter')
    await expect(changes).toHaveAttribute('aria-pressed', 'true')
    expect(await git('diff', '--cached', '--name-only')).toBe('')

    await setAppearance(page, 'light')
    const group = (name: string) =>
      pane.getByRole('region', { name, exact: true }).locator('.git-group-toggle')
    await group('Changes').click({ button: 'right' })
    const stageAll = page.getByRole('menuitem', { name: 'Stage All Changes', exact: true })
    await expect(stageAll).toBeVisible()
    await captureGitStep(page, '05-stage-group-menu-light.png')
    await stageAll.click()
    await expect(row('Staged Changes', preview)).toBeVisible()
    expect((await git('diff', '--cached', '--name-only')).trim().split('\n')).toEqual([
      preview,
      edited,
    ])
    await group('Staged Changes').click({ button: 'right' })
    const unstageAll = page.getByRole('menuitem', { name: 'Unstage All Changes', exact: true })
    await expect(unstageAll).toBeVisible()
    await captureGitStep(page, '06-unstage-group-menu-light.png')
    await unstageAll.click()
    await expect(row('Changes', preview)).toBeVisible()
    expect(await git('diff', '--cached', '--name-only')).toBe('')
    await expect(message).toHaveValue('Review draft')
    const push = pane.getByRole('button', { name: 'Push', exact: true })
    await push.click()
    const noRemotes = page.getByRole('dialog', { name: 'Push', exact: true })
    await expect(noRemotes.getByRole('alert')).toContainText('No Git remotes are configured')
    await expect(
      noRemotes.getByRole('button', { name: 'Open Terminal', exact: true }),
    ).toBeVisible()
    await captureGitStep(page, '06b-publish-needs-remote-light.png')
    await page.keyboard.press('Escape')
    await expect(noRemotes).toBeHidden()
    await expect(push).toBeFocused()
    expect(rendererErrors).toEqual([])
  } finally {
    if (ownsLock) await rm(lock)
    if (await git('diff', '--cached', '--name-only'))
      await git('restore', '--staged', '--source=HEAD', '--', '.')
    await rm(join(project, edited), { force: true })
    await page.getByRole('textbox', { name: 'Commit message', exact: true }).fill('')
  }
})

test('Git panel publishes with one click to the configured default among multiple remotes', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cohort-git-default-remote-'))
  const origin = join(folder, 'origin.git')
  const delivery = join(folder, 'delivery.git')
  const originalBranch = (await git('branch', '--show-current')).trim()
  const branch = 'feature/direct-publish'
  const ref = `refs/heads/${branch}`
  try {
    await git('init', '--bare', '--quiet', origin)
    await git('init', '--bare', '--quiet', delivery)
    await git('remote', 'add', 'origin', origin)
    await git('remote', 'add', 'delivery', delivery)
    await git('config', 'remote.pushDefault', 'delivery')
    await git('switch', '-c', branch)
    await refreshGitProject(page)
    await setAppearance(page, 'light')
    await page.setViewportSize({ width: 1440, height: 900 })
    await openWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    const push = pane.getByRole('button', { name: 'Push', exact: true })
    const pull = pane.getByRole('button', { name: 'Pull', exact: true })
    const buttons = pane.locator('.git-context-bar').getByRole('button')
    await expect(buttons).toHaveText([branch, '', 'Pull', 'Push'], { useInnerText: true })
    await expect(buttons.nth(1)).toHaveAccessibleName('Refresh Git Diffs')
    await expect(push).toBeEnabled()
    await captureGitStep(pane, '00a-unpublished-actions-light.png')
    await pull.click()
    await expect(pane.getByRole('alert')).toContainText(
      'This branch has no upstream to pull from. Push it first or set an upstream in Terminal.',
    )
    await expect(push).toBeEnabled()
    await captureGitStep(pane, '00b-unpublished-pull-guidance-light.png')
    await push.click()
    await expect(pane.getByText(`Pushed to delivery/${branch}.`, { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await git(`--git-dir=${delivery}`, 'rev-parse', ref)).toBe(
      await git('rev-parse', 'HEAD'),
    )
    expect(await git(`--git-dir=${origin}`, 'for-each-ref', '--format=%(refname)')).toBe('')
    expect((await git('rev-parse', '--abbrev-ref', '@{upstream}')).trim()).toBe(
      `delivery/${branch}`,
    )
    await captureGitStep(page, '08-direct-publish-done-light.png')
    expect(rendererErrors).toEqual([])
  } finally {
    await git('switch', originalBranch)
    if ((await git('config', '--get', 'remote.pushDefault').catch(() => '')).trim() === 'delivery')
      await git('config', '--unset', 'remote.pushDefault')
    const remotes = (await git('remote')).trim().split('\n')
    for (const remote of ['origin', 'delivery'])
      if (remotes.includes(remote)) await git('remote', 'remove', remote)
    await rm(folder, { recursive: true, force: true })
  }
})

test('Git panel pulls without a separate fetch action and keeps local files on failure', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cohort-git-panel-pull-'))
  const remote = join(folder, 'origin.git')
  const server = join(folder, 'server')
  const branch = 'feature/pull-review'
  const branchRef = `refs/heads/${branch}`
  const upstream = `origin/${branch}`
  const remoteFile = 'pull-review.txt'
  const localFile = join(project, remoteFile)
  const localDraft = 'local-refresh.txt'
  const originalBranch = (await git('branch', '--show-current')).trim()
  const serverGit = (...args: string[]) => git('-C', server, ...args)
  const advance = async (version: string): Promise<string> => {
    await writeFile(join(server, remoteFile), version)
    await serverGit('add', '--', remoteFile)
    await serverGit('commit', '-m', 'Remote review update')
    await serverGit('push', 'origin', `HEAD:${branchRef}`)
    return (await serverGit('rev-parse', 'HEAD')).trim()
  }
  try {
    await git('init', '--bare', '--quiet', remote)
    await git('switch', '-c', branch)
    await git('remote', 'add', 'origin', remote)
    await git('push', '--set-upstream', 'origin', `HEAD:${branchRef}`)
    await git('clone', '--quiet', '--branch', branch, remote, server)
    await serverGit('config', 'user.name', 'Git Diffs Tests')
    await serverGit('config', 'user.email', 'git-diffs@example.invalid')
    await git('config', 'user.name', 'Git Diffs Tests')
    await git('config', 'user.email', 'git-diffs@example.invalid')
    const localHead = (await git('rev-parse', 'HEAD')).trim()
    const incomingHead = await advance('Incoming change\n')

    await page.setViewportSize({ width: 1440, height: 900 })
    await setAppearance(page, 'light')
    await openWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    await resizeWorkbench(page, 360)
    const header = pane.locator('.git-context-bar')
    const branchPicker = header.getByRole('button', {
      name: 'Choose source workspace',
      exact: true,
    })
    const refresh = header.getByRole('button', { name: 'Refresh Git Diffs', exact: true })
    const pull = pane.getByRole('button', { name: 'Pull', exact: true })
    const incoming = pane.getByRole('button', { name: 'Pull 1', exact: true })
    const push = pane.getByRole('button', { name: 'Push', exact: true })
    const error = pane.getByRole('alert')
    const draft = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    await expect(header).toHaveText(new RegExp(`^${branch}\\s*Pull\\s*Push$`), {
      useInnerText: true,
    })
    await expect(branchPicker.locator('.lucide-git-branch')).toBeVisible()
    await expect(draft).not.toHaveAttribute('placeholder', /.+/)
    await expect(
      pane.getByText(/Staged files only|Stage only what you want to commit/),
    ).toHaveCount(0)
    await expect(header.getByRole('button', { name: 'Fetch remote status' })).toHaveCount(0)
    await expect(pull).toBeEnabled()
    await expect(push).toBeEnabled()
    await captureGitStep(pane, '01-tracked-branch-idle-light.png')

    const sourceDialog = page.getByRole('dialog', { name: 'Source workspace', exact: true })
    await branchPicker.press('Shift+F10')
    await expect(page.getByRole('menu', { name: 'Branch actions', exact: true })).toBeHidden()
    await expect(sourceDialog).toBeHidden()
    await branchPicker.click()
    await expect(sourceDialog).toBeVisible()
    await captureGitStep(page, '01a-branch-selector-light.png')
    await page.keyboard.press('Escape')
    await expect(sourceDialog).toBeHidden()
    await draft.fill('Draft survives the pull')

    await writeFile(join(project, localDraft), 'Only in this worktree.\n')
    await refresh.click()
    await expect(
      pane.getByRole('button', { name: `View Changes diff for ${localDraft}`, exact: true }),
    ).toBeVisible()
    await expect(pull).toBeEnabled()
    expect((await git('rev-parse', upstream)).trim()).toBe(localHead)
    await captureGitStep(pane, '01b-local-refresh-light.png')

    await expect
      .poll(() =>
        header.evaluate((bar) => {
          const buttons = Array.from(bar.querySelectorAll('button'), (button) =>
            button.getBoundingClientRect(),
          )
          const bounds = bar.getBoundingClientRect()
          return (
            buttons.length === 4 &&
            buttons.every(
              (button, index) =>
                button.width > 0 &&
                button.left >= (buttons[index - 1]?.right ?? bounds.left) &&
                button.right <= bounds.right,
            )
          )
        }),
      )
      .toBe(true)
    await push.click()
    await expect(error).toContainText('Sync it in Terminal')
    expect((await git(`--git-dir=${remote}`, 'rev-parse', branchRef)).trim()).toBe(incomingHead)
    await captureGitStep(pane, '02b-push-behind-rejected-light.png')

    await pull.press('Enter')
    await expect(pane.getByText(`Pulled from ${upstream}.`, { exact: true })).toBeVisible()
    await expect(pull).toBeFocused()
    await expect(push).toBeEnabled()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(draft).toHaveValue('Draft survives the pull')
    expect((await git('rev-parse', 'HEAD')).trim()).toBe(incomingHead)
    expect((await git('rev-parse', upstream)).trim()).toBe(incomingHead)
    expect(await readFile(localFile, 'utf8')).toBe('Incoming change\n')
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const state = await window.cohort.bootstrap()
          return state.projects.find((item) => item.id === state.activeProjectId)?.workspace?.head
        }),
      )
      .toBe(incomingHead)
    await captureGitStep(pane, '03-pull-complete-light.png')
    await push.click()
    await expect(
      pane.getByText(`No outgoing commits to ${upstream}.`, { exact: true }),
    ).toBeVisible()
    await captureGitStep(pane, '03b-push-up-to-date-light.png')

    await pull.click()
    await expect(
      pane.getByText(`No incoming commits from ${upstream}.`, { exact: true }),
    ).toBeVisible()
    await captureGitStep(pane, '03c-pull-up-to-date-light.png')

    const nextHead = await advance('Later remote change\n')
    expect((await git('rev-parse', upstream)).trim()).toBe(incomingHead)
    await expect(pull).toBeEnabled()
    await pull.click()
    await expect(pane.getByText(`Pulled from ${upstream}.`, { exact: true })).toBeVisible()
    expect((await git('rev-parse', 'HEAD')).trim()).toBe(nextHead)
    expect(await readFile(localFile, 'utf8')).toBe('Later remote change\n')
    await captureGitStep(pane, '04-pull-without-count-light.png')

    await advance('New remote version\n')
    await writeFile(localFile, 'Keep my local edit\n')
    await setAppearance(page, 'dark')
    await pull.click()
    await expect(error).toContainText('Pull would overwrite local files')
    await expect(error.getByRole('button', { name: 'Open Terminal', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await git('rev-parse', 'HEAD')).trim()).toBe(nextHead)
    expect(await readFile(localFile, 'utf8')).toBe('Keep my local edit\n')
    await captureGitStep(pane, '05-pull-blocked-dark.png')

    await git('commit', '-am', 'Keep the local review')
    const divergedHead = (await git('rev-parse', 'HEAD')).trim()
    await refreshGitProject(page)
    await expect(header).toHaveText(new RegExp(`^${branch}\\s*Pull 1\\s*Push 1$`), {
      useInnerText: true,
    })
    const outgoing = pane.getByRole('button', { name: 'Push 1', exact: true })
    await expect(incoming).toBeEnabled()
    await expect(outgoing).toBeEnabled()
    await incoming.click()
    await expect(error).toContainText('branches have diverged')
    await expect(error.getByRole('button', { name: 'Open Terminal', exact: true })).toBeEnabled()
    expect((await git('rev-parse', 'HEAD')).trim()).toBe(divergedHead)
    await captureGitStep(pane, '06a-diverged-narrow-dark.png')
    await page.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    try {
      await captureGitStep(pane, '06b-diverged-expanded-dark.png')
    } finally {
      await page.getByRole('button', { name: 'Restore split view', exact: true }).click()
    }

    const fork = join(folder, 'fork.git')
    await git('init', '--bare', '--quiet', fork)
    await git('remote', 'add', 'fork', fork)
    await git('config', `branch.${branch}.pushRemote`, 'fork')
    await expect(incoming).toBeEnabled()
    await expect(push).toBeEnabled()
    await push.click()
    await expect(pane.getByText(`Pushed to fork/${branch}.`, { exact: true })).toBeVisible()
    expect((await git(`--git-dir=${fork}`, 'rev-parse', branchRef)).trim()).toBe(divergedHead)
    expect((await git('rev-parse', '--abbrev-ref', '@{upstream}')).trim()).toBe(upstream)
    await captureGitStep(pane, '07-separate-push-dark.png')

    await git(`--git-dir=${remote}`, 'update-ref', '-d', branchRef)
    await incoming.click()
    await expect(error).toContainText('The upstream branch no longer exists on the remote.')
    await expect(error.getByRole('button', { name: 'Open Terminal', exact: true })).toBeVisible()
    await captureGitStep(pane, '07b-pull-failure-inline-dark.png')
    expect(rendererErrors).toEqual([])
  } finally {
    await rm(join(project, localDraft), { force: true })
    if ((await git('ls-files', '--', remoteFile)).trim())
      await git('restore', '--source=HEAD', '--staged', '--worktree', '--', remoteFile)
    await git('switch', originalBranch)
    const remotes = (await git('remote')).trim().split('\n')
    for (const name of ['origin', 'fork'])
      if (remotes.includes(name)) await git('remote', 'remove', name)
    await rm(folder, { recursive: true, force: true })
    await page.getByRole('textbox', { name: 'Commit message', exact: true }).fill('')
  }
})

test('Git panel asks for ambiguous remotes and pushes directly once the branch tracks its chosen remote', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cohort-git-panel-remotes-'))
  const delivery = join(folder, 'delivery.git')
  const mirror = join(folder, 'mirror.git')
  const originalBranch = (await git('branch', '--show-current')).trim()
  const branch = 'feature/panel-review'
  const ref = `refs/heads/${branch}`
  const action = (name: string) => page.getByRole('button', { name, exact: true })
  const refresh = async (): Promise<void> => {
    await refreshGitProject(page)
    const local = action('Refresh Git Diffs')
    await local.click()
    await expect(local).toBeEnabled()
  }
  try {
    await git('init', '--bare', '--quiet', delivery)
    await git('init', '--bare', '--quiet', mirror)
    await git('remote', 'add', 'delivery', delivery)
    await git('remote', 'add', 'mirror', mirror)
    await git('switch', '-c', branch)
    await git('config', 'user.name', 'Git Diffs Tests')
    await git('config', 'user.email', 'git-diffs@example.invalid')
    await page.setViewportSize({ width: 1440, height: 900 })
    await setAppearance(page, 'light')
    await openWorkspaceTool(page, 'Git Diffs')
    await refresh()
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    const note = pane.getByRole('button', { name: 'View Changes diff for notes.txt', exact: true })
    await note.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Stage Changes', exact: true }).click()
    await pane
      .getByRole('textbox', { name: 'Commit message', exact: true })
      .fill('docs: review workspace notes')
    await action('Commit staged changes').click()
    await expect(pane.getByText('Committed staged changes locally.', { exact: true })).toBeVisible()
    await captureGitStep(page, '09-commit-before-publish-light.png')
    await writeFile(join(project, 'local-draft.txt'), 'This draft stays local.\n')
    await refresh()

    await expect(action('Push')).toBeEnabled()
    await pane.getByRole('button', { name: 'Choose source workspace', exact: true }).click({
      button: 'right',
    })
    await expect(page.getByRole('menu', { name: 'Branch actions', exact: true })).toBeHidden()
    const pushDialog = page.getByRole('dialog', { name: 'Push', exact: true })
    await expect(pushDialog).toBeHidden()
    await captureGitStep(pane, '10-branch-right-click-light.png')
    await action('Push').click()
    const confirmPush = pushDialog.getByRole('button', { name: 'Push', exact: true })
    await expect(confirmPush).toBeDisabled()
    expect(await git(`--git-dir=${delivery}`, 'for-each-ref', '--format=%(refname)')).toBe('')
    await captureGitStep(page, '11-choose-remote-light.png')
    await pushDialog.getByRole('combobox', { name: 'Remote' }).selectOption({ label: 'delivery' })
    await expect(pushDialog.getByText(`delivery/${branch}`, { exact: true })).toBeVisible()
    await captureGitStep(page, '12-remote-chosen-light.png')
    await confirmPush.click()
    await expect(pane.getByText(`Pushed to delivery/${branch}.`, { exact: true })).toBeVisible()
    const published = (await git('rev-parse', 'HEAD')).trim()
    expect((await git(`--git-dir=${delivery}`, 'rev-parse', ref)).trim()).toBe(published)
    expect(await git(`--git-dir=${mirror}`, 'for-each-ref', '--format=%(refname)')).toBe('')
    expect((await git('rev-parse', '--abbrev-ref', '@{upstream}')).trim()).toBe(
      `delivery/${branch}`,
    )
    expect(
      await git(`--git-dir=${delivery}`, 'ls-tree', '--name-only', ref, 'local-draft.txt'),
    ).toBe('')
    await captureGitStep(page, '13-published-after-choice-light.png')

    await git('switch', '-c', 'fixture-remote-advance')
    await git('commit', '--allow-empty', '-m', 'Remote-only change')
    const remoteHead = (await git('rev-parse', 'HEAD')).trim()
    await git('push', delivery, `${remoteHead}:${ref}`)
    await git('switch', branch)
    await git('update-ref', `refs/remotes/delivery/${branch}`, published)
    await git('commit', '--allow-empty', '-m', 'Follow-up local commit')
    await refresh()
    await setAppearance(page, 'dark')
    const push = action('Push 1')
    await expect(push).toBeEnabled()
    await captureGitStep(pane.locator('.git-context-bar'), '14-counted-push-dark.png')
    await push.click()
    const pushIssue = pane.getByRole('alert')
    await expect(pushIssue).toContainText('Sync it in Terminal')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const openTerminal = pushIssue.getByRole('button', { name: 'Open Terminal', exact: true })
    await expect(openTerminal).toBeVisible()
    await expect(pushIssue.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
    expect((await git(`--git-dir=${delivery}`, 'rev-parse', ref)).trim()).toBe(remoteHead)
    await captureGitStep(page, '15-push-rejected-inline-dark.png')
    await openTerminal.click()
    await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    try {
      await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
        'data-terminal-status',
        'running',
      )
      if (captureDir) {
        await expect(page.locator('.terminal-host:visible .xterm-rows')).not.toHaveText(/^\s*$/)
        await captureGitStep(page, '16-open-terminal-dark.png')
      }
    } finally {
      await action('Close Terminal tab').click()
      const confirm = page.getByRole('dialog', { name: 'Close Terminal?', exact: true })
      if (await confirm.isVisible())
        await confirm.getByRole('button', { name: 'Stop and close', exact: true }).click()
      await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
    }
    await git('fetch', 'delivery', branch)
    await git('rebase', `delivery/${branch}`)
    await openWorkspaceTool(page, 'Git Diffs')
    await refresh()
    await action('Push 1').click()
    await expect(pane.getByText(`Pushed to delivery/${branch}.`, { exact: true })).toBeVisible()
    expect(await git(`--git-dir=${delivery}`, 'rev-parse', ref)).toBe(
      await git('rev-parse', 'HEAD'),
    )
    await captureGitStep(page, '17-push-recovered-dark.png')
    expect(rendererErrors).toEqual([])
  } finally {
    if (await git('diff', '--cached', '--name-only'))
      await git('restore', '--staged', '--source=HEAD', '--', '.')
    await git('switch', originalBranch)
    const remotes = (await git('remote')).trim().split('\n')
    for (const remote of ['delivery', 'mirror'])
      if (remotes.includes(remote)) await git('remote', 'remove', remote)
    if (!(await readFile(join(project, 'notes.txt'), 'utf8').catch(() => null)))
      await writeFile(join(project, 'notes.txt'), 'Existing untracked work\n')
    await rm(join(project, 'local-draft.txt'), { force: true })
    await rm(folder, { recursive: true, force: true })
  }
})

test('Git panel checks unconfirmed publication and recovers from refresh and stale changes without repeating writes', async () => {
  const branch = 'feature/panel-review'
  const head = 'a'.repeat(40)
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const workspace = state.projects.find((item) => item.id === state.activeProjectId)?.workspace
  if (workspace) Object.assign(workspace, { branch, head })
  const fixture = await fixtureWindow(state)
  try {
    const target: GitRemoteTarget = {
      id: '1'.repeat(64),
      remote: 'origin',
      branch,
      destination: 'git.example.invalid/team/review.git',
      unavailable: null,
    }
    await setGitState(fixture, { branch, head, staged: [], changes: [change] })
    await fixture.evaluate((target) => {
      const bridge = window.cohort as DesktopBridge & GitFixture
      bridge.setGitRemoteResults({ status: 'resolved', target }, [
        {
          status: 'unconfirmed',
          message: 'Git did not confirm the remote update. Check the remote before trying again.',
          previousHead: null,
        },
        { status: 'done' },
      ])
    }, target)
    await setAppearance(fixture, 'dark')
    await fixture.setViewportSize({ width: 900, height: 750 })
    await openWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    const push = pane.getByRole('button', { name: 'Push', exact: true })
    await push.click()
    const error = pane.getByRole('alert')
    await expect(error).toContainText('did not confirm the remote update')
    await expect(fixture.getByRole('dialog')).toHaveCount(0)
    await expect(push).toBeEnabled()
    await expect(error.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
    await captureGitStep(fixture, '18-publish-unconfirmed-inline-narrow-dark.png')
    const check = error.getByRole('button', { name: 'Check remote', exact: true })
    await push.click()
    await expect(check).toBeFocused()
    expect(
      await fixture.evaluate(() =>
        (window.cohort as DesktopBridge & GitFixture).gitRemoteOperations(),
      ),
    ).toMatchObject([{ action: 'publish' }])
    await check.click()
    await expect(pane.getByText(`Pushed to origin/${branch}.`, { exact: true })).toBeVisible()
    expect(
      await fixture.evaluate(() =>
        (window.cohort as DesktopBridge & GitFixture).gitRemoteOperations(),
      ),
    ).toMatchObject([{ action: 'publish' }, { action: 'publish', check: { previousHead: null } }])
    await captureGitStep(fixture, '19-publish-verified-narrow-dark.png')

    await setAppearance(fixture, 'light')
    const message = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    await message.fill('Review draft')
    const refreshFailure = 'The source scan did not finish.'
    await fixture.evaluate((failure) => {
      const bridge = window.cohort as DesktopBridge & GitFixture
      bridge.setGitMutationBlocked(true)
      bridge.setGitRefreshFailure(failure)
    }, refreshFailure)
    await pane
      .getByRole('button', { name: `View Changes diff for ${change.path}`, exact: true })
      .click({ button: 'right' })
    await fixture.getByRole('menuitem', { name: 'Stage Changes', exact: true }).click()
    await expect(pane.getByRole('button', { name: 'Updating Git…', exact: true })).toBeVisible()
    await expect(push).toBeEnabled()
    await push.click()
    await expect(pane.getByText('Wait for Git Diffs to finish updating.')).toBeVisible()
    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitMutationBlocked(false),
    )
    await expect(error).toContainText(
      `Staged a-very-long-file-name.ts. Refresh failed: ${refreshFailure}`,
    )
    await expect(fixture.getByRole('alert').filter({ hasText: refreshFailure })).toHaveCount(1)
    await expect(message).toHaveValue('Review draft')
    await expect(error.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
    await push.click()
    await expect(pane.getByText('Refresh Git Diffs before trying again.')).toBeVisible()
    expect(
      await fixture.evaluate(() =>
        (window.cohort as DesktopBridge & GitFixture).gitRemoteOperations(),
      ),
    ).toMatchObject([{ action: 'publish' }, { action: 'publish', check: { previousHead: null } }])
    await captureGitStep(fixture, '20-stage-applied-refresh-failed-light.png')
    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitRefreshFailure(null),
    )
    await error.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(error).toHaveCount(0)
    await expect(message).toHaveValue('Review draft')
    const staged = pane.getByRole('button', {
      name: `View Staged Changes diff for ${change.path}`,
      exact: true,
    })
    await expect(staged).toBeVisible()
    expect(
      await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).gitOperations()),
    ).toMatchObject([{ action: 'stage', paths: [change.path] }])
    await captureGitStep(fixture, '21-stage-list-refreshed-light.png')

    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitFailure(
        'The selected files changed. Refresh before staging or unstaging.',
      ),
    )
    await staged.click({ button: 'right' })
    await fixture.getByRole('menuitem', { name: 'Unstage Changes', exact: true }).click()
    await expect(error).toContainText('The selected files changed.')
    await expect(error.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
    await captureGitStep(fixture, '22-stale-change-refresh-light.png')
    await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).setGitFailure(null))
    await error.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(error).toHaveCount(0)
    await expect(staged).toBeVisible()
    await expect(message).toHaveValue('Review draft')
    expect(
      await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).gitOperations()),
    ).toMatchObject([
      { action: 'stage', paths: [change.path] },
      { action: 'unstage', paths: [change.path] },
    ])
    await captureGitStep(fixture, '23-stale-change-reviewed-light.png')
  } finally {
    await fixture.close()
  }
})

async function setGitState(target: Page, value: Parameters<GitFixture['setGitState']>[1]) {
  await target.evaluate(async (value) => {
    const snapshot = await window.cohort.bootstrap()
    const bridge = window.cohort as DesktopBridge & GitFixture
    bridge.setGitState(snapshot.activeProjectId!, value)
  }, value)
}

test('Git multi-selection scopes stage, unstage and confirmed discard to the chosen files', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state)
  try {
    const changes = ['one.ts', 'keep.ts', 'new.ts'].map((path) => ({
      ...change,
      path,
      status: path === 'new.ts' ? '?' : 'M',
    }))
    await setGitState(fixture, { staged: [], changes })
    await setAppearance(fixture, 'dark')
    await addWorkspaceTool(fixture, 'Git Diffs')
    const row = (path: string, group = 'Changes') =>
      fixture.getByRole('button', { name: `View ${group} diff for ${path}`, exact: true })
    const item = (name: string) => fixture.getByRole('menuitem', { name, exact: true })
    const one = row('one.ts')
    const keep = row('keep.ts')
    const last = row('new.ts')
    await one.click()
    await last.click({ modifiers: ['Shift'] })
    await expect(keep).toHaveAttribute('aria-pressed', 'true')
    await keep.click({ modifiers: ['ControlOrMeta'] })
    await expect(keep).toHaveAttribute('aria-pressed', 'false')
    await keep.click({ button: 'right' })
    await expect(item('Stage Changes')).toBeVisible()
    await fixture.keyboard.press('Escape')
    await one.click({ button: 'right' })
    await expect(item('Stage 2 Files')).toBeVisible()
    await captureGitStep(fixture, 'multi-01-stage-dark.png')
    await item('Stage 2 Files').click()
    await expect(keep).toBeVisible()
    const staged = row('one.ts', 'Staged Changes')
    await staged.click()
    await row('new.ts', 'Staged Changes').click({ modifiers: ['ControlOrMeta'] })
    await staged.press('Shift+F10')
    await expect(item('Unstage 2 Files')).toBeFocused()
    await expect(fixture.getByRole('menuitem', { name: /Discard/ })).toHaveCount(0)
    await captureGitStep(fixture, 'multi-02-unstage-dark.png')
    await item('Unstage 2 Files').click()
    await expect(one).toBeVisible()
    await setAppearance(fixture, 'light')
    await one.click()
    await last.click({ modifiers: ['ControlOrMeta'] })
    await last.click({ button: 'right' })
    const discard = item('Discard Changes in 2 Files…')
    await expect(discard).toBeVisible()
    await captureGitStep(fixture, 'multi-03-discard-light.png')
    await discard.click()
    const dialog = fixture.getByRole('dialog', { name: 'Discard Changes?' })
    await expect(dialog.getByText('one.ts')).toBeVisible()
    await expect(dialog.getByText('new.ts')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await captureGitStep(fixture, 'multi-04-confirm-light.png')
    await fixture.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await last.click({ button: 'right' })
    await discard.click()
    await dialog.getByRole('button', { name: 'Discard Changes' }).click()
    await expect(one).toHaveCount(0)
    await expect(last).toHaveCount(0)
    await expect(keep).toBeVisible()
    await captureGitStep(fixture, 'multi-05-result-light.png')
    const operations = await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).gitOperations(),
    )
    expect(operations.map((op) => op.action)).toEqual(['stage', 'unstage', 'discard'])
  } finally {
    await fixture.close()
  }
})

async function expectGitEmptyCentered(pane: Locator): Promise<void> {
  await expect
    .poll(() =>
      pane.locator('.git-unavailable').evaluate((element) => {
        const area = element.getBoundingClientRect()
        const content = [...element.children].map((child) => child.getBoundingClientRect())
        if (!content.length) throw new Error('The Git empty state has no visible content.')
        const left = Math.min(...content.map((child) => child.left))
        const right = Math.max(...content.map((child) => child.right))
        const top = Math.min(...content.map((child) => child.top))
        const bottom = Math.max(...content.map((child) => child.bottom))
        return Math.max(
          Math.abs((left + right) / 2 - area.x - area.width / 2),
          Math.abs((top + bottom) / 2 - area.y - area.height / 2),
        )
      }),
    )
    .toBeLessThan(2)
}

test('composer floating diff pill summarizes Git changes and opens Git Diffs on click', async ({}, testInfo) => {
  const base = await page.evaluate(() => window.cohort.bootstrap())

  // Clean Git project -> pill is hidden.
  const cleanState = interactionState(base)
  cleanState.projects[0]!.changes = []
  cleanState.projects[0]!.changeSummary = { files: 0, additions: 0, deletions: 0 }
  const cleanFixture = await fixtureWindow(cleanState)
  try {
    await expect(cleanFixture.locator('.composer-changes-pill')).toHaveCount(0)
  } finally {
    await cleanFixture.close()
  }

  // Non-Git project -> pill is hidden even if changes array is non-empty.
  const nonGitState = interactionState(base)
  nonGitState.projects[0]!.workspace = {
    ...nonGitState.projects[0]!.workspace!,
    repositoryPath: null,
  }
  nonGitState.projects[0]!.changes = [{ path: 'notes.md', previousPath: null, status: 'M' }]
  nonGitState.projects[0]!.changeSummary = { files: 1, additions: 3, deletions: 1 }
  const nonGitFixture = await fixtureWindow(nonGitState)
  try {
    await expect(nonGitFixture.locator('.composer-changes-pill')).toHaveCount(0)
  } finally {
    await nonGitFixture.close()
  }

  // Dirty Git project -> shows file count + added/removed lines above composer and opens Git Diffs.
  const dirtyState = interactionState(base)
  dirtyState.projects[0]!.changes = [
    { path: 'src/app.ts', previousPath: null, status: 'M' },
    { path: 'src/utils.ts', previousPath: null, status: '?' },
    { path: 'README.md', previousPath: null, status: 'M' },
  ]
  dirtyState.projects[0]!.changeSummary = { files: 3, additions: 42, deletions: 15 }
  const fixture = await fixtureWindow(dirtyState)
  try {
    await setGitState(fixture, { staged: [], changes: [change] })
    const pill = fixture.getByRole('button', {
      name: 'Review 3 changed files in Git Diffs (+42, -15)',
      exact: true,
    })
    await expect(pill).toBeVisible()
    await expect(pill).toContainText('3 files changed')
    await expect(pill.locator('.composer-changes-added')).toHaveText('+42')
    await expect(pill.locator('.composer-changes-removed')).toHaveText('-15')

    const docked = await fixture.locator('.composer-wrap').evaluate((wrap) => {
      const bar = wrap.querySelector('.composer-changes-pill')!.getBoundingClientRect()
      const composer = wrap.querySelector('.composer')!.getBoundingClientRect()
      return {
        height: Math.round(bar.height),
        gapToComposer: Math.abs(Math.round(composer.top - bar.bottom)),
        leftInset: Math.round(bar.left - composer.left),
        rightInset: Math.round(composer.right - bar.right),
      }
    })
    expect(docked.height).toBeGreaterThanOrEqual(28)
    expect(docked.gapToComposer).toBeLessThanOrEqual(1)
    expect(docked.leftInset).toBeGreaterThanOrEqual(12)
    expect(Math.abs(docked.leftInset - docked.rightInset)).toBeLessThanOrEqual(1)

    await setAppearance(fixture, 'light')
    await fixture.screenshot({
      path: testInfo.outputPath('composer-changes-pill-light.png'),
      animations: 'disabled',
    })
    await setAppearance(fixture, 'dark')
    await fixture.screenshot({
      path: testInfo.outputPath('composer-changes-pill-dark.png'),
      animations: 'disabled',
    })

    await pill.click()
    await expect(fixture.getByRole('region', { name: 'Git Diffs', exact: true })).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('composer-changes-pill-opened-dark.png'),
      animations: 'disabled',
    })
    await setAppearance(fixture, 'light')
    await fixture.screenshot({
      path: testInfo.outputPath('composer-changes-pill-opened-light.png'),
      animations: 'disabled',
    })
  } finally {
    await fixture.close()
  }
})

test('Git Diffs reuses one view and draft from every entrypoint, with keyboard-safe staged-only commits', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state)
  try {
    await setGitState(fixture, { staged: [change], changes: [change] })
    await addWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    const message = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    const commit = pane.getByRole('button', { name: 'Commit staged changes', exact: true })
    const tab = fixture.getByRole('tab', { name: 'Git Diffs', exact: true })
    const panelId = await tab.getAttribute('aria-controls')
    await expect(commit).toBeDisabled()
    await message.fill('First review')
    await message.press('Enter')
    await expect(message).toHaveValue('First review\n')
    await message.evaluate((element) => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          isComposing: true,
          bubbles: true,
        }),
      )
    })
    expect(
      await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).gitOperations()),
    ).toEqual([])
    await pane
      .getByRole('button', { name: `View Staged Changes diff for ${change.path}`, exact: true })
      .click()
    await addWorkspaceTool(fixture, 'Git Diffs')
    await expect(tab).toBeFocused()
    await expect(tab).toHaveAttribute('aria-controls', panelId!)
    await addWorkspaceTool(fixture, 'Files')
    await fixture.getByRole('button', { name: 'Add workspace tool', exact: true }).click()
    await fixture.getByRole('menuitem', { name: /^Git Diffs/ }).click()
    await expect(message).toHaveValue('First review\n')
    await expect(
      pane.getByRole('button', {
        name: `View Staged Changes diff for ${change.path}`,
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      fixture.getByRole('tab', { name: /^Git Diffs(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(1)
    await expect(fixture.locator('.workbench-tab-ordinal')).toHaveCount(0)
    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitFailure(
        'Commit rejected: index.lock is held by another Git process.',
      ),
    )
    await message.evaluate((element) => {
      const form = (element as HTMLTextAreaElement).form
      if (!form) throw new Error('Commit message is missing its native form.')
      form.requestSubmit()
      form.requestSubmit()
    })
    await expect(pane.getByRole('alert')).toContainText('index.lock')
    await expect(message).toHaveValue('First review\n')
    expect(
      await fixture.evaluate(
        () =>
          (window.cohort as DesktopBridge & GitFixture)
            .gitOperations()
            .filter((operation) => operation.action === 'commit').length,
      ),
    ).toBe(1)
    await expectWorkspaceTabsContained(fixture)
  } finally {
    await fixture.close()
  }
})

test('missing Git is centered, retryable and distinct from a non-repository folder', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await setGitState(fixture, { state: 'missing-git' })
    await setAppearance(fixture, 'dark')
    await openWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    await expect(
      pane.getByRole('heading', { name: 'Install Git to view changes', exact: true }),
    ).toBeVisible()
    await expect(pane.getByRole('button', { name: 'Install Git', exact: true })).toBeVisible()
    await expectGitEmptyCentered(pane)
    await fixture.screenshot({ path: testInfo.outputPath('git-missing-dark.png') })
    await setGitState(fixture, { state: 'not-repository' })
    await pane.getByRole('button', { name: 'Check again', exact: true }).click()
    await expect(
      pane.getByRole('heading', { name: 'This folder is not managed by Git', exact: true }),
    ).toBeVisible()
    await expectGitEmptyCentered(pane)
    await expect(pane.getByRole('button', { name: 'Install Git', exact: true })).toHaveCount(0)
    await expect(pane.getByRole('textbox', { name: 'Commit message', exact: true })).toHaveCount(0)
    await expect(pane.getByRole('alert')).toHaveCount(0)
    await fixture.screenshot({ path: testInfo.outputPath('git-folder-unmanaged-dark.png') })
    await expect(pane.getByRole('button', { name: 'Open Terminal', exact: true })).toBeVisible()
    await setGitState(fixture, { state: 'ready', staged: [], changes: [] })
    await pane.getByRole('button', { name: 'Check again', exact: true }).click()
    await expect(
      pane.getByRole('heading', { name: 'Working tree clean', exact: true }),
    ).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('a pending diff invalidated by staging cannot surface its obsolete error or replace the refreshed preview', async () => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await setGitState(fixture, { staged: [], changes: [change] })
    await openWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    await pane
      .getByRole('button', { name: `View Changes diff for ${change.path}`, exact: true })
      .click()
    await expect(
      pane.getByRole('region', { name: `Diff for ${change.path}`, exact: true }),
    ).toContainText('Synthetic fixture diff')
    await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).blockNextGitDiff())
    await fixture.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect
      .poll(() =>
        fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).pendingGitDiff()),
      )
      .toBe(true)
    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitMutationBlocked(true),
    )
    await pane.getByRole('button', { name: `Stage ${change.path}`, exact: true }).click()
    await expect
      .poll(() =>
        fixture.evaluate(
          () => (window.cohort as DesktopBridge & GitFixture).gitOperations().length,
        ),
      )
      .toBe(1)
    await fixture.evaluate(() => (window.cohort as DesktopBridge & GitFixture).failPendingGitDiff())
    await fixture.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    await expect(pane.getByRole('alert')).toHaveCount(0)
    await fixture.evaluate(() =>
      (window.cohort as DesktopBridge & GitFixture).setGitMutationBlocked(false),
    )
    await expect(
      pane.getByRole('region', { name: `Diff for ${change.path}`, exact: true }),
    ).toContainText('Synthetic fixture diff')
    await expect(
      pane.getByRole('button', {
        name: `View Staged Changes diff for ${change.path}`,
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(pane.getByRole('alert')).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('Git Diffs fits a 360px pane and becomes a two-column review when expanded in both themes', async ({}, testInfo) => {
  const fixture = await fixtureWindow(
    interactionState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await fixture.setViewportSize({ width: 1500, height: 900 })
    await setAppearance(fixture, 'dark')
    await setGitState(fixture, {
      branch: 'feature/a-very-long-branch-name-that-must-not-overflow-the-workbench',
      staged: [change],
      changes: [change],
    })
    await openWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    const expectLeadingControlsAligned = () =>
      expect
        .poll(() =>
          pane.evaluate((panel) => {
            const label = panel.querySelector('.git-commit-form label')
            if (!label) return null
            const labelLeft = label.getBoundingClientRect().left
            const iconsAligned = Array.from(
              panel.querySelectorAll<SVGSVGElement>(
                '.git-branch-label > svg, .git-group-toggle > svg',
              ),
              (icon) => {
                const { left, width } = icon.getBoundingClientRect()
                const viewBox = icon.viewBox.baseVal
                const stroke = Number.parseFloat(getComputedStyle(icon).strokeWidth)
                const paintedLeft =
                  left + ((icon.getBBox().x - viewBox.x - stroke / 2) * width) / viewBox.width
                return Math.abs(labelLeft - paintedLeft) <= 0.5
              },
            )
            return { inset: labelLeft - panel.getBoundingClientRect().left, iconsAligned }
          }),
        )
        .toEqual({ inset: 14, iconsAligned: [true, true, true] })
    const expectFileRowLayout = () =>
      expect
        .poll(() =>
          pane.locator('.git-change-group').evaluateAll((groups) =>
            groups.map((group) => {
              const label = group.querySelector('.git-group-toggle strong')
              const icon = group.querySelector('.git-file-select > svg')
              const groupAction = group.querySelector('.git-group-heading > .icon-button')
              const fileAction = group.querySelector('.git-file-action')
              if (!label || !icon || !groupAction || !fileAction) return null
              return {
                iconAligned:
                  Math.abs(
                    icon.getBoundingClientRect().left - label.getBoundingClientRect().left,
                  ) <= 0.5,
                actionInset: Math.round(
                  groupAction.getBoundingClientRect().right -
                    fileAction.getBoundingClientRect().right,
                ),
              }
            }),
          ),
        )
        .toEqual([
          { iconAligned: true, actionInset: 10 },
          { iconAligned: true, actionInset: 10 },
        ])
    await pane
      .getByRole('button', { name: `View Changes diff for ${change.path}`, exact: true })
      .click()
    await resizeWorkbench(fixture, 360)
    await expectLeadingControlsAligned()
    await expectFileRowLayout()
    await expect
      .poll(() => pane.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
      .toBe(true)
    const compact = await pane.evaluate((element) => {
      const controls = element.querySelector('.git-control-column')!.getBoundingClientRect()
      const preview = element.querySelector('.git-diff-preview')!.getBoundingClientRect()
      return {
        stacked: preview.y >= controls.bottom - 1,
        sameLeft: Math.abs(preview.x - controls.x) < 1,
      }
    })
    expect(compact).toEqual({ stacked: true, sameLeft: true })
    await expectWorkspaceTabsContained(fixture)
    await fixture.screenshot({ path: testInfo.outputPath('git-diffs-compact-dark.png') })
    await captureGitStep(pane, '01-indented-rows-compact-dark.png')
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect
      .poll(() =>
        pane.evaluate((element) => {
          const controls = element.querySelector('.git-control-column')!.getBoundingClientRect()
          const preview = element.querySelector('.git-diff-preview')!.getBoundingClientRect()
          return preview.x >= controls.right - 1 && Math.abs(preview.y - controls.y) < 1
        }),
      )
      .toBe(true)
    await fixture.screenshot({ path: testInfo.outputPath('git-diffs-expanded-dark.png') })
    await setAppearance(fixture, 'light')
    await expect(pane).toBeVisible()
    await expectLeadingControlsAligned()
    await expectFileRowLayout()
    await fixture.screenshot({ path: testInfo.outputPath('git-diffs-expanded-light.png') })
    await captureGitStep(pane, '02-indented-rows-expanded-light.png')

    await setGitState(fixture, { staged: [], changes: [] })
    const expectEmptyLabelsAligned = () =>
      expect
        .poll(() =>
          pane.locator('.git-change-group').evaluateAll((groups) =>
            groups.map((group) => {
              const label = group.querySelector('.git-group-toggle strong')
              const empty = group.querySelector('.git-group-empty')
              return Boolean(
                label &&
                empty &&
                Math.abs(label.getBoundingClientRect().left - empty.getBoundingClientRect().left) <=
                  0.5,
              )
            }),
          ),
        )
        .toEqual([true, true])
    await expectEmptyLabelsAligned()
    await captureGitStep(pane, '03-empty-groups-expanded-light.png')
    await fixture.getByRole('button', { name: 'Restore split view', exact: true }).click()
    await setAppearance(fixture, 'dark')
    await expectEmptyLabelsAligned()
    await captureGitStep(pane, '04-empty-groups-compact-dark.png')
  } finally {
    await fixture.close()
  }
})

test('real Git diffs compare HEAD/index/worktree and commit only staged content through the desktop bridge', async ({}, testInfo) => {
  const path = 'git-ui-feature.ts'
  const absolute = join(project, path)
  await git('config', 'user.name', 'Cohort UI Test')
  await git('config', 'user.email', 'cohort-ui@example.invalid')
  await writeFile(absolute, 'export const value = "original"\n')
  await git('add', '--', path)
  await git(
    'commit',
    '--quiet',
    '-m',
    'Git Diffs fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  try {
    await writeFile(absolute, 'export const value = "staged"\n')
    await git('add', '--', path)
    await writeFile(absolute, 'export const value = "working copy"\n')
    await page.evaluate(async () => {
      const snapshot = await window.cohort.bootstrap()
      await window.cohort.command({ type: 'refresh', projectId: snapshot.activeProjectId! })
    })
    await openWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    await pane
      .getByRole('button', { name: `View Staged Changes diff for ${path}`, exact: true })
      .click()
    await expect(pane.locator('.diff-row.added')).toContainText('"staged"')
    await expect(pane.locator('.git-patch')).not.toContainText('"working copy"')
    await pane.getByRole('button', { name: `View Changes diff for ${path}`, exact: true }).click()
    await expect(pane.locator('.diff-row.added')).toContainText('"working copy"')
    const message = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    const submitted = 'feat: review staged changes\n\nPreserve the working copy.'
    await message.fill(submitted)
    await addWorkspaceTool(page, 'Git Diffs')
    await expect(message).toHaveValue(submitted)
    await addWorkspaceTool(page, 'Files')
    await openWorkspaceTool(page, 'Git Diffs')
    await expect(message).toHaveValue(submitted)
    const savedPreferences = async () =>
      workbenchPreferencesSchema.parse(
        await page.evaluate((key) => {
          const raw = localStorage.getItem(key)
          return raw ? JSON.parse(raw) : null
        }, WORKBENCH_STORAGE_KEY),
      )
    await expect
      .poll(async () =>
        Object.values((await savedPreferences()).directories).some((view) =>
          view.tabs.some(
            (tab) =>
              tab.id === view.active && tab.kind === 'git-diffs' && tab.message === submitted,
          ),
        ),
      )
      .toBe(true)
    await page.reload()
    await expect(message).toHaveValue(submitted)
    const saved = await savedPreferences()
    expect(
      Object.values(saved.directories)
        .flatMap((view) => view.tabs)
        .filter((tab) => tab.kind === 'git-diffs'),
    ).toHaveLength(1)
    await message.press('Control+Enter')
    await expect(pane.getByText('Committed staged changes locally.', { exact: true })).toBeVisible()
    await expect(message).toHaveValue('')
    expect((await git('log', '-1', '--format=%B')).trimEnd()).toBe(submitted)
    expect(await git('show', `HEAD:${path}`)).toBe('export const value = "staged"\n')
    expect(await readFile(absolute, 'utf8')).toBe('export const value = "working copy"\n')
    await expect(
      pane.getByRole('button', { name: `View Staged Changes diff for ${path}`, exact: true }),
    ).toHaveCount(0)
    await expect(
      pane.getByRole('button', { name: `View Changes diff for ${path}`, exact: true }),
    ).toBeVisible()
    await pane.getByRole('button', { name: `Stage ${path}`, exact: true }).click()
    await expect(
      pane.getByRole('button', { name: `View Staged Changes diff for ${path}`, exact: true }),
    ).toBeVisible()
    await expect(pane.locator('.diff-row.added')).toContainText('"working copy"')
    await expect(pane.getByRole('alert')).toHaveCount(0)
    await pane.getByRole('button', { name: `Unstage ${path}`, exact: true }).click()
    await expect(
      pane.getByRole('button', { name: `View Changes diff for ${path}`, exact: true }),
    ).toBeVisible()
    await expect(pane.locator('.diff-row.added')).toContainText('"working copy"')
    await expect(pane.getByRole('alert')).toHaveCount(0)
    expect(await readFile(absolute, 'utf8')).toBe('export const value = "working copy"\n')
    await setAppearance(page, 'dark')
    await page.screenshot({ path: testInfo.outputPath('git-diffs-native-dark.png') })
    expect(rendererErrors).toEqual([])
  } finally {
    await git('restore', '--staged', '--source=HEAD', '--', path)
    await writeFile(absolute, await git('show', `HEAD:${path}`))
  }
  expect(await sourceStatus()).toBe(initialStatus)
})

test('real desktop reports missing Git on PATH and recovers after Git is available again', async () => {
  const previous = await application.evaluate(() => process.env.PATH)
  try {
    await application.evaluate(() => {
      process.env.PATH = ''
    })
    await openWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    await pane.getByRole('button', { name: 'Refresh Git Diffs', exact: true }).click()
    await expect(
      pane.getByRole('heading', { name: 'Install Git to view changes', exact: true }),
    ).toBeVisible()
    await expect(pane.getByRole('button', { name: 'Install Git', exact: true })).toBeVisible()
  } finally {
    await application.evaluate(({}, previous) => {
      if (previous === undefined) delete process.env.PATH
      else process.env.PATH = previous
    }, previous)
  }
  const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
  await pane.getByRole('button', { name: 'Check again', exact: true }).click()
  await expect(pane.getByRole('textbox', { name: 'Commit message', exact: true })).toBeVisible()
  await expect(
    pane.getByRole('heading', { name: 'Install Git to view changes', exact: true }),
  ).toHaveCount(0)
  expect(rendererErrors).toEqual([])
})

test('a real non-Git folder shows a centered unmanaged-folder notice and preserves the repository view', async ({}, testInfo) => {
  const folder = await mkdtemp(join(tmpdir(), 'cohort-unmanaged-git-ui-'))
  await writeFile(join(folder, 'README.md'), 'An ordinary folder without Git.\n')
  const canonical = await realpath(folder)
  const previous = await page.evaluate(
    async () => (await window.cohort.bootstrap()).activeProjectId!,
  )
  let patched = false
  try {
    await application.evaluate(({ dialog }, folder) => {
      const fixture: AttachmentDialogFixture = { original: dialog.showOpenDialog, calls: [] }
      Reflect.set(globalThis, 'gitFolderDialogFixture', fixture)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, folder)
    patched = true
    await openWorkspaceTool(page, 'Git Diffs')
    const message = page.getByRole('textbox', { name: 'Commit message', exact: true })
    await message.fill('Retain the repository review draft')
    await openFolderPicker(page)
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const state = await window.cohort.bootstrap()
          return state.projects.find((project) => project.id === state.activeProjectId)?.path
        }),
      )
      .toBe(canonical)
    await addWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    await expect(
      pane.getByRole('heading', { name: 'This folder is not managed by Git', exact: true }),
    ).toBeVisible()
    await expectGitEmptyCentered(pane)
    await expect(pane.getByRole('alert')).toHaveCount(0)
    await expect(pane.getByRole('textbox', { name: 'Commit message', exact: true })).toHaveCount(0)
    await expect(pane.getByRole('button', { name: 'Install Git', exact: true })).toHaveCount(0)
    for (const theme of ['dark', 'light']) {
      await setAppearance(page, theme)
      await expectGitEmptyCentered(pane)
      await page.screenshot({
        path: testInfo.outputPath(`git-folder-unmanaged-native-${theme}.png`),
      })
    }
    await page.evaluate(
      (projectId) => window.cohort.command({ type: 'select-project', projectId }),
      previous,
    )
    await openWorkspaceTool(page, 'Git Diffs')
    await expect(message).toHaveValue('Retain the repository review draft')
    await expect(
      page.getByRole('tab', { name: /^Git Diffs(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(1)
    await message.fill('')
    expect(rendererErrors).toEqual([])
  } finally {
    try {
      if (patched)
        await application.evaluate(({ dialog }) => {
          const fixture = Reflect.get(
            globalThis,
            'gitFolderDialogFixture',
          ) as AttachmentDialogFixture
          dialog.showOpenDialog = fixture.original
          Reflect.deleteProperty(globalThis, 'gitFolderDialogFixture')
        })
      await page.evaluate(
        (projectId) => window.cohort.command({ type: 'select-project', projectId }),
        previous,
      )
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
})

test('Git Diffs allows staging and committing while an Agent run is active', async () => {
  const base = await page.evaluate(() => window.cohort.bootstrap())
  const state = interactionState(base)
  const targetProject = state.projects[0]!
  const targetDiscussion = state.discussions[0]!
  targetDiscussion.status = 'running'
  state.agentRuns = [
    {
      runId: 'active-run-git-test',
      projectId: targetProject.id,
      discussionId: targetDiscussion.id,
      memberId: targetDiscussion.memberId,
      owner: 'user',
      phase: 'discussion',
      startedAt: Date.now(),
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await setGitState(fixture, { staged: [], changes: [change] })
    await openWorkspaceTool(fixture, 'Git Diffs')
    const pane = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    await pane.getByRole('button', { name: `Stage ${change.path}`, exact: true }).click()
    await expect(
      pane.getByRole('button', {
        name: `View Staged Changes diff for ${change.path}`,
        exact: true,
      }),
    ).toBeVisible()
    const message = pane.getByRole('textbox', { name: 'Commit message', exact: true })
    await message.fill('feat: commit while agent is running')
    await pane.getByRole('button', { name: 'Commit staged changes', exact: true }).click()
    await expect(pane.getByText('Committed staged changes locally.', { exact: true })).toBeVisible()
    await expect(pane.getByRole('alert')).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('Git Diffs syncs external Git changes across the pane, composer diff pill and header branch without window focus', async ({}, testInfo) => {
  const originalBranch = (await git('branch', '--show-current')).trim()
  const originalHead = (await git('rev-parse', 'HEAD')).trim()
  const tracked = 'terminal-sync-tracked.ts'
  const unstaged = 'terminal-sync-unstaged.ts'
  const branch = 'terminal-sync-branch'
  await git('config', 'user.name', 'Cohort UI Test')
  await git('config', 'user.email', 'cohort-ui@example.invalid')
  try {
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    await openWorkspaceTool(page, 'Git Diffs')
    const pane = page.getByRole('region', { name: 'Git Diffs', exact: true })
    const headerPicker = page
      .locator('.workspace-header')
      .getByRole('button', { name: 'Choose source workspace' })
    const pill = page.locator('.composer-changes-pill')
    await expect(headerPicker).toContainText(originalBranch)
    await expect(pill).toContainText('1 file changed')
    await setAppearance(page, 'dark')
    await page.screenshot({ path: testInfo.outputPath('01-initial-before-terminal-dark.png') })

    // Simulate Terminal staging one file and creating another while Git Diffs is open.
    await writeFile(join(project, tracked), 'export const synced = "staged"\n')
    await git('add', '--', tracked)
    await writeFile(join(project, unstaged), 'export const synced = "unstaged"\n')

    await pane.getByRole('button', { name: 'Refresh Git Diffs', exact: true }).click()
    await expect(
      pane.getByRole('button', { name: `View Staged Changes diff for ${tracked}`, exact: true }),
    ).toBeVisible()
    await expect(
      pane.getByRole('button', { name: `View Changes diff for ${unstaged}`, exact: true }),
    ).toBeVisible()
    await expect(pill).toContainText('3 files changed')
    await page.screenshot({ path: testInfo.outputPath('02-terminal-changes-synced-dark.png') })

    // Switch away to Files, then commit and switch branch in Terminal without blurring the window.
    await addWorkspaceTool(page, 'Files')
    await git('commit', '--quiet', '-m', 'Commit from simulated terminal')
    await git('switch', '-c', branch)
    await rm(join(project, unstaged), { force: true })

    // Switching back to Git Diffs immediately refreshes both the pane and project-level Git indicators.
    await openWorkspaceTool(page, 'Git Diffs')
    await expect(
      pane.getByRole('button', { name: `View Staged Changes diff for ${tracked}`, exact: true }),
    ).toHaveCount(0)
    await expect(
      pane.getByRole('button', { name: `View Changes diff for ${unstaged}`, exact: true }),
    ).toHaveCount(0)
    await expect(headerPicker).toContainText(branch)
    await expect(pill).toContainText('1 file changed')
    await expect(
      pane.getByRole('button', { name: 'View Changes diff for notes.txt', exact: true }),
    ).toBeVisible()
    await expect(pane.getByRole('alert')).toHaveCount(0)
    await page.screenshot({
      path: testInfo.outputPath('03-terminal-commit-branch-synced-dark.png'),
    })
    await setAppearance(page, 'light')
    await page.screenshot({
      path: testInfo.outputPath('04-terminal-commit-branch-synced-light.png'),
    })
    expect(rendererErrors).toEqual([])
  } finally {
    await rm(join(project, unstaged), { force: true })
    await git('switch', '--force', originalBranch)
    await git('reset', '--hard', originalHead)
    await git('branch', '-D', branch).catch(() => {})
    await rm(join(project, tracked), { force: true })
    await page.evaluate(async () => {
      const snapshot = await window.cohort.bootstrap()
      if (snapshot.activeProjectId)
        await window.cohort.command({ type: 'refresh', projectId: snapshot.activeProjectId })
    })
  }
  expect(await sourceStatus()).toBe(initialStatus)
})
