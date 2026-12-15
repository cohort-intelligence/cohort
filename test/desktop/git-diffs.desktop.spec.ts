import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopBridge } from '../../src/shared/contracts/desktop'
import type { GitChange, GitMutation, GitSnapshot } from '../../src/shared/git-diffs'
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
    },
  ): void
  setGitFailure(message: string | null): void
  gitOperations(): GitMutation[]
  blockNextGitDiff(): void
  pendingGitDiff(): boolean
  failPendingGitDiff(): void
  setGitMutationBlocked(blocked: boolean): void
}

const change: GitChange = {
  path: 'src/a-very-long-folder-name/a-very-long-file-name.ts',
  previousPath: null,
  status: 'M',
  conflicted: false,
}

async function setGitState(target: Page, value: Parameters<GitFixture['setGitState']>[1]) {
  await target.evaluate(async (value) => {
    const snapshot = await window.cohort.bootstrap()
    const bridge = window.cohort as DesktopBridge & GitFixture
    bridge.setGitState(snapshot.activeProjectId!, value)
  }, value)
}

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
    await pane
      .getByRole('button', { name: `View Changes diff for ${change.path}`, exact: true })
      .click()
    await resizeWorkbench(fixture, 360)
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
    await fixture.screenshot({ path: testInfo.outputPath('git-diffs-expanded-light.png') })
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
