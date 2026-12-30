import { expect, test } from '@playwright/test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { WorkspaceSnapshot } from '../../src/shared/contracts'
import { personalProject } from '../../src/shared/personal'
import {
  application,
  attachmentPng,
  chooseComposerAttachment,
  data,
  directory,
  fixtureImage,
  fixtureWindow,
  interactionState,
  launch,
  mockOpenDialog,
  page,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'
import { setAppearance } from '../support/settings'
import { openFolderPicker, selectRecentProject } from '../support/project-navigation'
import { openWorkspaceTool, setWorkspaceWidth } from '../support/workbench'

setupWorkspaceSuite()

function personalState(base: WorkspaceSnapshot, recents = 0): WorkspaceSnapshot {
  const state = interactionState(base)
  state.activeProjectId = null
  state.personal = personalProject(
    join(process.platform === 'win32' ? 'C:\\CohortData' : '/cohort-data', 'personal', 'runtime'),
  )
  state.personal.team.members[0]!.model = 'personal-fast'
  state.connection = {
    status: 'ready',
    authenticated: true,
    error: null,
    models: [
      { id: 'personal-fast', name: 'Instant Fast', supportsVision: true },
      { id: 'personal-thoughtful', name: 'Instant Thoughtful', supportsVision: true },
    ],
  }
  state.modelConnections = undefined
  state.discussions = state.discussions.filter((item) => item.projectId !== 'personal')
  state.recentWorkspaces = Array.from({ length: recents }, (_, index) => {
    const name = ['Atlas', 'Design notes', 'Research', 'Website', 'Experiments', 'Older work'][
      index
    ]!
    return {
      id: `recent-${index}`,
      projectId: state.projects[0]!.id,
      path: join(process.platform === 'win32' ? 'C:\\Projects' : '/projects', name),
      name,
      branch: index === 1 ? 'feature/notes' : 'main',
      worktree: index === 1,
      lastOpenedAt: Date.now() - index * 1000,
    }
  })
  return state
}

test('Instant works with zero projects, focuses chat, and submits once without interrupting IME', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  state.projects = []
  state.discussions = []
  const fixture = await fixtureWindow(state)
  const errors: string[] = []
  fixture.on('pageerror', (error) => errors.push(error.message))
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    await expect(fixture.locator('.composer-recipient')).toHaveCount(0)
    await expect(fixture.getByRole('region', { name: 'Instant home' })).toBeVisible()
    await expect(fixture.getByRole('button', { name: 'Instant', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(fixture.getByRole('button', { name: 'Project', exact: true })).toHaveText(
      'Project',
    )
    await expect(fixture.locator('.header-title')).toContainText('Instant')
    await expect(fixture.getByRole('button', { name: 'New chat', exact: true })).toBeVisible()
    await expect(fixture.locator('.sidebar-agents, .sidebar-team-entry, .branch-line')).toHaveCount(
      0,
    )
    await expect(fixture.getByRole('button', { name: 'Show Agent configuration' })).toHaveCount(0)
    await expect(fixture.getByRole('button', { name: 'Refresh project' })).toHaveCount(0)
    await expect(fixture.getByRole('button', { name: 'Add attachment', exact: true })).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('personal-empty-home.png'),
      animations: 'disabled',
    })
    await fixture.getByRole('button', { name: 'Workspace tools', exact: true }).click()
    const menu = fixture.getByRole('menu', { name: 'Workspace tools', exact: true })
    await expect(menu.getByRole('menuitem')).toHaveCount(1)
    await expect(menu.getByRole('menuitem')).toContainText('Terminal')
    await fixture.keyboard.press('Escape')
    await setAppearance(fixture, 'dark')
    await message.fill('你好，我有一个想法')
    await message.press('Shift+Enter')
    await expect(message).toHaveValue('你好，我有一个想法\n')
    await message.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true })
    expect(
      await fixture.evaluate(
        () =>
          Reflect.get(window.cohort, 'commands')().filter(
            (command: { type: string }) => command.type === 'send',
          ).length,
      ),
    ).toBe(0)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(true))
    await fixture.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(fixture.getByRole('region', { name: 'Instant home' })).toHaveCount(0)
    await expect(fixture.locator('.conversation-history')).toContainText('你好，我有一个想法')
    await expect(fixture.locator('article[data-sending]')).toBeInViewport()
    await expect(message).toBeFocused()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-chat-sending-dark.png'),
      animations: 'disabled',
    })
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(false))
    await expect(fixture.locator('article[data-sending]')).toHaveCount(0)
    await expect(fixture.locator('article.message.user')).toHaveCount(1)
    await expect(message).toBeEditable()
    await expect(message).toHaveValue('')
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.projects).toEqual([])
    expect(after.discussions).toHaveLength(1)
    expect(after.discussions[0]!.projectId).toBe('personal')
    expect(
      await fixture.evaluate(
        () =>
          Reflect.get(window.cohort, 'commands')().filter(
            (command: { type: string }) => command.type === 'send',
          ).length,
      ),
    ).toBe(1)
    expect(errors).toEqual([])
  } finally {
    await fixture.close()
  }
})

test('every explicit Instant entry opens a fresh chat without adding empty history rows', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const history = fixture.getByRole('navigation', { name: 'Instant conversations', exact: true })
    const instant = fixture
      .getByRole('button', { name: 'Instant', exact: true })
      .or(fixture.getByRole('button', { name: 'Instant', exact: true }))
    await expect(message).toBeFocused()
    await expect(history.getByRole('button')).toHaveCount(0)
    await message.fill('A recorded Instant conversation')
    await message.press('Enter')
    const recorded = history.getByRole('button', {
      name: 'A recorded Instant conversation',
      exact: true,
    })
    await expect(recorded).toHaveAttribute('aria-current', 'page')
    await expect(
      fixture.getByRole('button', { name: 'Choose source workspace', exact: true }),
    ).toHaveCount(0)
    await instant.click()
    await expect(fixture.getByRole('region', { name: 'Instant home', exact: true })).toBeVisible()
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
    await expect(history.locator('.discussion-row')).toHaveCount(1)
    await expect(recorded).not.toHaveAttribute('aria-current', 'page')
    await message.fill('An unsent thought')
    await instant.click()
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
    await expect(history.locator('.discussion-row')).toHaveCount(1)
    await recorded.click()
    await expect(fixture.locator('.conversation-history')).toContainText(
      'A recorded Instant conversation',
    )
    await fixture.reload()
    await expect(fixture.locator('.conversation-history')).toContainText(
      'A recorded Instant conversation',
    )
    await fixture.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
    await instant.click()
    await expect(fixture.getByRole('region', { name: 'Instant home', exact: true })).toBeVisible()
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.discussions.filter((item) => item.projectId === 'personal')).toHaveLength(2)
    expect(
      after.discussions.filter((item) => item.projectId === 'personal' && item.messages.length),
    ).toHaveLength(1)
  } finally {
    await fixture.close()
  }
})

test('Instant prepares a new draft when its previously ready conversation is no longer available', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state)
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    const next = await fixture.evaluate(() => window.cohort.bootstrap())
    const previous = next.discussions.find((item) => item.projectId === 'personal')!.id
    next.discussions = next.discussions.filter((item) => item.projectId !== 'personal')
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), next)
    await expect
      .poll(async () =>
        (await fixture.evaluate(() => window.cohort.bootstrap())).discussions
          .filter((item) => item.projectId === 'personal')
          .map((item) => item.id),
      )
      .toHaveLength(1)
    await expect(
      fixture.getByRole('button', { name: 'Start a new chat', exact: true }),
    ).toHaveCount(0)
    await expect(message).toBeFocused()
    expect(
      (await fixture.evaluate(() => window.cohort.bootstrap())).discussions.filter(
        (item) => item.projectId === 'personal',
      ),
    ).toHaveLength(1)
    expect(
      (await fixture.evaluate(() => window.cohort.bootstrap())).discussions.find(
        (item) => item.projectId === 'personal',
      )!.id,
    ).not.toBe(previous)
  } finally {
    await fixture.close()
  }
})

test('Instant reports a draft-creation failure once and supports an explicit retry', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state, [], undefined, {
    personalCreationError: 'The personal history could not be saved.',
  })
  try {
    await expect(fixture.locator('.error-banner')).toContainText(
      'The personal history could not be saved.',
    )
    const retry = fixture.getByRole('button', { name: 'Start a new chat', exact: true })
    await expect(retry).toBeEnabled()
    await fixture.getByRole('button', { name: 'Settings', exact: true }).click()
    await fixture.getByRole('button', { name: 'Back to chat', exact: true }).click()
    expect(
      await fixture.evaluate(
        () =>
          Reflect.get(window.cohort, 'commands')().filter(
            (command: { type: string }) => command.type === 'create-discussion',
          ).length,
      ),
    ).toBe(1)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setPersonalCreationError')(null))
    await retry.click()
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
    await expect(fixture.locator('.error-banner')).toBeHidden()
  } finally {
    await fixture.close()
  }
})

test('page navigation separates keyboard focus from activation and switches the whole page', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 2)
  const fixture = await fixtureWindow(state)
  try {
    const message = fixture.locator('.composer textarea')
    await expect(message).toBeFocused()
    await message.fill('Do not discard while moving tab focus')
    const before = await fixture.evaluate(() => window.cohort.bootstrap())
    const instant = fixture.getByRole('button', { name: 'Instant', exact: true })
    const project = fixture.getByRole('button', { name: 'Project', exact: true })
    const navigation = fixture.getByRole('navigation', {
      name: 'Workspace navigation',
      exact: true,
    })
    await expect(navigation.getByRole('button')).toHaveCount(2)
    const bounds = await navigation.getByRole('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect()
        return { x: box.x, y: box.y, width: box.width }
      }),
    )
    expect(bounds[0]!.y).toBe(bounds[1]!.y)
    expect(bounds[0]!.x + bounds[0]!.width).toBeLessThanOrEqual(bounds[1]!.x)
    await instant.focus()
    await instant.press('End')
    await expect(project).toBeFocused()
    await project.press('Home')
    await expect(instant).toBeFocused()
    await instant.press('ArrowRight')
    await expect(project).toBeFocused()
    await expect(instant).toHaveAttribute('aria-current', 'page')
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    await expect(recents).toBeHidden()
    await expect(message).toHaveValue('Do not discard while moving tab focus')
    await project.press('Enter')
    await expect(project).toHaveAttribute('aria-current', 'page')
    await expect(recents).toBeVisible()
    await expect(
      fixture.getByRole('searchbox', { name: 'Search projects', exact: true }),
    ).toBeFocused()
    await expect(fixture.locator('.header-title')).toHaveText('Project')
    await expect(
      fixture.getByRole('heading', { name: 'Recent projects', exact: true }),
    ).toBeVisible()
    await expect(message).toBeHidden()
    await expect(message).toHaveValue('Do not discard while moving tab focus')
    await expect(fixture.getByRole('region', { name: 'Instant home' })).toHaveCount(0)
    await expect(fixture.getByRole('button', { name: 'Workspace tools', exact: true })).toHaveCount(
      0,
    )
    await expect(fixture.locator('.sidebar .recent-workspaces')).toHaveCount(0)
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).activeProjectId).toBeNull()
    await project.focus()
    await project.press('ArrowLeft')
    await expect(instant).toBeFocused()
    await expect(project).toHaveAttribute('aria-current', 'page')
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).discussions).toEqual(
      before.discussions,
    )
    await instant.press('Space')
    await expect(instant).toHaveAttribute('aria-current', 'page')
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.discussions.filter((item) => item.projectId === 'personal')).toHaveLength(1)
    expect(after.discussions.find((item) => item.projectId === 'personal')!.id).not.toBe(
      before.discussions.find((item) => item.projectId === 'personal')!.id,
    )
  } finally {
    await fixture.close()
  }
})

test('Project home searches names and paths in recency order and preserves browsing through Settings', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 6)
  state.recentWorkspaces!.reverse()
  const fixture = await fixtureWindow(state)
  try {
    const message = fixture.locator('.composer textarea')
    await expect(message).toBeFocused()
    await message.fill('Retain this while finding a project')
    const before = await fixture.evaluate(() => window.cohort.bootstrap())
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    const search = fixture.getByRole('searchbox', { name: 'Search projects', exact: true })
    await expect(search).toBeFocused()
    await expect(search).toHaveCSS('outline-style', 'none')
    await expect(recents.locator('.project-search-field')).toHaveCSS('outline-width', '2px')
    await expect(recents.locator('.recent-workspace-name strong')).toHaveText([
      'Atlas',
      'Design notes',
      'Research',
      'Website',
      'Experiments',
      'Older work',
    ])
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0)
    await expect(fixture.getByRole('button', { name: 'Show Agent configuration' })).toHaveCount(0)
    await expect(
      fixture.getByRole('button', { name: 'Choose source workspace', exact: true }),
    ).toHaveCount(0)
    await expect(fixture.getByRole('button', { name: 'Refresh project' })).toHaveCount(0)
    await fixture.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
    await search.press('Enter')
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).discussions).toEqual(
      before.discussions,
    )
    await search.fill('  dEsIgN  ')
    await expect(recents.locator('li')).toHaveCount(1)
    await expect(recents.getByText('Worktree', { exact: true })).toBeVisible()
    await expect(recents.getByRole('status')).toHaveText('1 matching project')
    await setAppearance(fixture, 'light')
    await expect(search).toHaveValue('  dEsIgN  ')
    await expect(fixture.locator('.header-title')).toHaveText('Project')
    await search.fill(
      state.recentWorkspaces!.find((item) => item.name === 'Research')!.path.toUpperCase(),
    )
    await expect(recents.locator('.recent-workspace-name strong')).toHaveText(['Research'])
    await recents
      .getByRole('button', { name: 'Remove Research from recent workspaces', exact: true })
      .click()
    await expect(recents.getByText('No matching projects. Try another name or path.')).toBeVisible()
    await expect(recents.getByRole('button', { name: 'Open folder...', exact: true })).toBeFocused()
    await recents.getByRole('button', { name: 'Clear search', exact: true }).click()
    await expect(search).toBeFocused()
    await expect(recents.locator('li')).toHaveCount(5)
    await search.fill('er')
    await expect(recents.locator('.recent-workspace-name strong')).toHaveText([
      'Experiments',
      'Older work',
    ])
    await recents
      .getByRole('button', { name: 'Remove Experiments from recent workspaces', exact: true })
      .click()
    await expect(
      recents.getByRole('button', { name: 'Open Older work', exact: true }),
    ).toBeFocused()
    await search.fill('')
    await setWorkspaceWidth(fixture, 580)
    expect(
      await recents.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await fixture.screenshot({
      path: testInfo.outputPath('project-home-compact.png'),
      animations: 'disabled',
    })
    await expect(message).toHaveValue('Retain this while finding a project')
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.activeProjectId).toBeNull()
    expect(after.projects).toEqual(before.projects)
    expect(after.discussions).toEqual(before.discussions)
  } finally {
    await fixture.close()
  }
})

test('empty Project navigation supports folder browsing without expanding the sidebar', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 2)
  const fixture = await fixtureWindow(state)
  try {
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    for (const name of ['Atlas', 'Design notes']) {
      await recents
        .getByRole('button', { name: `Remove ${name} from recent workspaces`, exact: true })
        .click()
    }
    await expect(recents.locator('li')).toHaveCount(0)
    await expect(
      recents.getByText('No recent folders. Open any folder to get started.'),
    ).toBeVisible()
    await expect(recents.getByRole('button', { name: 'Open folder...', exact: true })).toBeFocused()
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.projects).toEqual(state.projects)
    expect(after.activeProjectId).toBeNull()
    expect(after.recentWorkspaces).toEqual([])
    await fixture.getByRole('button', { name: 'Collapse project navigation', exact: true }).click()
    const rail = fixture.getByRole('complementary', {
      name: 'Collapsed project navigation',
      exact: true,
    })
    const project = rail.getByRole('button', { name: 'Project', exact: true })
    await project.click()
    await expect(project).toHaveAttribute('aria-current', 'page')
    await expect(recents.getByRole('button', { name: 'Open folder...', exact: true })).toBeEnabled()
    await setWorkspaceWidth(fixture, 580)
    expect(
      await fixture
        .locator('.sidebar')
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await fixture.screenshot({
      path: testInfo.outputPath('project-navigation-empty-compact.png'),
      animations: 'disabled',
    })
    await rail.getByRole('button', { name: 'Expand project navigation', exact: true }).click()
    await expect(rail).toBeHidden()
    await expect(recents.getByRole('button', { name: 'Open folder...', exact: true })).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('opened projects hide recents until requested without closing them on background refresh', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const projectTab = fixture.getByRole('button', { name: 'Project', exact: true })
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    const message = fixture.locator('.composer textarea')
    await expect(recents).toBeHidden()
    await expect(fixture.locator('.sidebar .branch-line, .sidebar .change-count')).toHaveCount(0)
    await message.fill('Keep this project discussion draft')
    await projectTab.click()
    await expect(recents).toBeVisible()
    const next = await fixture.evaluate(() => window.cohort.bootstrap())
    const current = next.projects.find((item) => item.id === next.activeProjectId)!
    current.branch = 'refreshed-branch'
    current.workspace = {
      ...current.workspace!,
      id: 'background-source-version',
      branch: 'refreshed-branch',
    }
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), next)
    await expect(fixture.locator('.header-title')).toHaveText('Project')
    await expect(
      fixture.locator('.sidebar').getByText('refreshed-branch', { exact: true }),
    ).toHaveCount(0)
    await expect(recents).toBeVisible()
    await expect(message).toBeHidden()
    await expect(message).toHaveValue('Keep this project discussion draft')
    await expect(recents.getByText('refreshed-branch', { exact: true })).toHaveCount(0)
    const other = state.recentWorkspaces!.find((item) => item.projectId !== current.id)!
    await recents
      .getByRole('button', { name: `Remove ${other.name} from recent workspaces`, exact: true })
      .click()
    await expect(recents).toBeVisible()
    const entry = state.recentWorkspaces!.find((item) => item.projectId === current.id)!
    await recents.getByRole('button', { name: `Open ${entry.name}`, exact: true }).click()
    await expect(recents).toBeHidden()
    await expect(message).toHaveValue('Keep this project discussion draft')
    await expect
      .poll(() =>
        fixture.evaluate(() => {
          const element = document.activeElement
          return {
            visible:
              element instanceof HTMLElement &&
              element !== document.body &&
              !element.closest('[hidden], [inert]') &&
              element.checkVisibility(),
            disabled: element?.matches(':disabled'),
          }
        }),
      )
      .toMatchObject({ visible: true, disabled: false })
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expect(recents).toBeHidden()
      await fixture.screenshot({
        path: testInfo.outputPath(`project-open-${theme}.png`),
        animations: 'disabled',
      })
    }
    await setWorkspaceWidth(fixture, 580)
    expect(
      await fixture
        .locator('.sidebar')
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await fixture.screenshot({
      path: testInfo.outputPath('project-open-compact.png'),
      animations: 'disabled',
    })
    await projectTab.click()
    await expect(recents).toBeVisible()
    await recents
      .getByRole('button', { name: `Remove ${entry.name} from recent workspaces`, exact: true })
      .click()
    await expect(recents).toBeVisible()
    await expect(recents.getByRole('button', { name: 'Open folder...', exact: true })).toBeFocused()
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).activeProjectId).toBe(
      current.id,
    )
    await fixture.reload()
    await expect(recents).toBeHidden()
    await expect(message).toHaveValue('Keep this project discussion draft')
  } finally {
    await fixture.close()
  }
})

test('Project contains recent folders and removal without losing the current Instant draft', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 6)
  const fixture = await fixtureWindow(state, [], undefined, { unavailableRecents: ['recent-0'] })
  try {
    const message = fixture.locator('.composer textarea')
    await expect(message).toBeFocused()
    await message.fill('Keep this personal idea')
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    await expect(recents).toBeHidden()
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    await expect(recents.locator('li')).toHaveCount(6)
    await expect(recents.getByText('Worktree', { exact: true })).toHaveCount(1)
    await expect(recents.getByText('feature/notes', { exact: true })).toBeVisible()
    await expect(
      recents.getByRole('button', { name: 'Open Atlas', exact: true }),
    ).toHaveAccessibleDescription(/Local\s*main/)
    await expect(recents.getByText('Older work', { exact: true })).toHaveCount(1)
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await fixture.screenshot({
        path: testInfo.outputPath(`project-navigation-${theme}.png`),
        animations: 'disabled',
      })
    }
    await recents.getByRole('button', { name: 'Open Atlas', exact: true }).click()
    await expect(fixture.getByRole('alert')).toContainText('This workspace is unavailable')
    await expect(recents).toBeVisible()
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).activeProjectId).toBeNull()
    await expect(message).toHaveValue('Keep this personal idea')
    await recents
      .getByRole('button', { name: 'Remove Atlas from recent workspaces', exact: true })
      .click()
    await expect(recents.getByRole('button', { name: 'Open Atlas', exact: true })).toHaveCount(0)
    await expect(recents.locator('li')).toHaveCount(5)
    await expect(
      recents.getByRole('button', { name: 'Open Design notes worktree', exact: true }),
    ).toBeFocused()
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.projects).toHaveLength(state.projects.length)
    expect(after.recentWorkspaces).toHaveLength(5)
    await recents.getByRole('button', { name: 'Open Research', exact: true }).click()
    await expect(recents).toBeHidden()
    await expect(fixture.getByRole('button', { name: 'Instant', exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    )
    await fixture.getByRole('button', { name: 'Instant', exact: true }).click()
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
  } finally {
    await fixture.close()
  }
})

test('fresh Instant entries leave project drafts alone and the current chat survives reload', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 1)
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    await message.fill('Personal draft')
    await selectRecentProject(fixture, state.projects[0]!.id)
    await expect(message).toHaveValue('')
    await message.fill('Project-only draft')
    await fixture.getByRole('button', { name: 'Instant', exact: true }).click()
    await expect(message).toHaveValue('')
    await message.fill('A new Instant draft')
    await fixture.getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('A new Instant draft')
    expect(
      (await fixture.evaluate(() => window.cohort.bootstrap())).discussions.filter(
        (item) => item.projectId === 'personal',
      ),
    ).toHaveLength(1)
    await message.press('Enter')
    await expect(message).toHaveValue('')
    await expect(
      fixture
        .getByRole('navigation', { name: 'Instant conversations', exact: true })
        .getByRole('button', { name: 'A new Instant draft', exact: true }),
    ).toBeVisible()
    await fixture.getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(message).toBeFocused()
    await message.fill('Next personal draft')
    await expect
      .poll(() => fixture.evaluate(() => localStorage.getItem('cohort:ui:v2')))
      .toContain('Next personal draft')
    await fixture.reload()
    await expect(message).toHaveValue('Next personal draft')
    await expect(message).toBeFocused()
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(after.discussions.filter((item) => item.projectId === 'personal')).toHaveLength(2)
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    await expect(
      fixture.getByRole('region', { name: 'Recent workspaces', exact: true }),
    ).toBeHidden()
    expect((await fixture.evaluate(() => window.cohort.bootstrap())).activeProjectId).toBe(
      state.projects[0]!.id,
    )
    await expect(message).toHaveValue('Project-only draft')
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    await expect(
      fixture.getByRole('region', { name: 'Recent workspaces', exact: true }),
    ).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('offline Instant offers one Provider setup action and keeps drafts and model controls', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const connected = state.connection
  state.connection = { status: 'disconnected', authenticated: false, error: null, models: [] }
  state.providers = []
  state.personal!.team.members[0]!.model = null
  const fixture = await fixtureWindow(state)
  try {
    const composer = fixture.locator('.composer')
    const message = composer.getByRole('textbox', { name: 'Message', exact: true })
    const setup = composer.getByRole('button', { name: 'Connect provider', exact: true })
    const modelControl = composer.getByRole('button', {
      name: 'Configure model for cohort',
      exact: true,
    })
    const send = composer.getByRole('button', { name: 'Send message', exact: true })
    await expect(message).toBeFocused()
    await expect(setup).toBeVisible()
    await expect(modelControl).toHaveCount(0)
    await expect(message).toHaveAttribute('placeholder', 'Ask anything, or type / for commands...')
    await setAppearance(fixture, 'light')
    await composer.screenshot({
      path: testInfo.outputPath('instant-provider-setup-light.png'),
      animations: 'disabled',
    })
    await setWorkspaceWidth(fixture, 580)
    await setAppearance(fixture, 'dark')
    await expect(setup).toBeInViewport()
    await composer.screenshot({
      path: testInfo.outputPath('instant-provider-setup-compact-dark.png'),
      animations: 'disabled',
    })
    await message.fill('An offline idea')
    await expect(send).toBeDisabled()
    await setup.focus()
    await fixture.keyboard.press('Enter')
    const settings = fixture.getByRole('region', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    await expect(settings.getByRole('tab', { name: 'Providers', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(settings.getByRole('tab', { name: /^Repository/ })).toHaveCount(0)
    await expect(settings.getByRole('tab', { name: /Team/ })).toHaveCount(0)
    await settings.getByRole('button', { name: 'Back to chat', exact: true }).click()
    await expect(message).toHaveValue('An offline idea')
    await fixture.evaluate(async () => {
      const snapshot = await window.cohort.bootstrap()
      snapshot.providers = [
        {
          id: 'local',
          name: 'Local Provider',
          provider: {
            type: 'openai',
            baseUrl: 'http://127.0.0.1:11434/v1',
            wireApi: 'completions',
          },
          environmentNames: [],
        },
      ]
      Reflect.get(window.cohort, 'setSnapshot')(snapshot)
    })
    await expect(setup).toHaveCount(0)
    await expect(modelControl).toBeVisible()
    await send.click()
    await expect(
      fixture.getByRole('button', {
        name: 'Connect to load models',
        exact: true,
      }),
    ).toBeFocused()
    await expect(message).toHaveValue('An offline idea')
    await fixture.keyboard.press('Escape')
    await fixture.evaluate(async (connection) => {
      const snapshot = await window.cohort.bootstrap()
      Reflect.get(
        window.cohort,
        'setSnapshot',
      )({ ...snapshot, connection, modelConnections: undefined, providers: [] })
    }, connected)
    await expect(setup).toHaveCount(0)
    await expect(send).toBeEnabled()
    await modelControl.click()
    const agentSettings = fixture.getByRole('dialog', { name: 'Agent settings', exact: true })
    await expect(agentSettings.getByRole('tab', { name: 'Model', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(agentSettings.getByRole('tab', { name: 'Skills', exact: true })).toBeVisible()
    await expect(agentSettings.getByRole('tab', { name: 'Tools', exact: true })).toBeVisible()
    const model = agentSettings.getByRole('combobox', { name: 'Model', exact: true })
    await expect(model).toBeVisible()
    await expect(fixture.getByRole('textbox', { name: 'Model', exact: true })).toHaveCount(0)
    await expect(
      fixture.getByRole('option', { name: /Inherit Team/, includeHidden: true }),
    ).toHaveCount(0)
    await model.selectOption('personal-thoughtful')
    await expect
      .poll(
        async () =>
          (await fixture.evaluate(() => window.cohort.bootstrap())).personal!.team.members[0]!
            .model,
      )
      .toBe('personal-thoughtful')
    await fixture.keyboard.press('Escape')
  } finally {
    await fixture.close()
  }
})

test('personal image drafts remain attached to their chat and failed sends retain text and images', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const image = fixtureImage('d', 'personal-idea.png')
  const fixture = await fixtureWindow(state, [], undefined, {
    retainSnapshot: true,
    attachments: [image],
  })
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    await fixture.evaluate(
      (selection) => Reflect.get(window.cohort, 'setFileSelection')(selection),
      { paths: [], attachments: [image.attachment] },
    )
    await chooseComposerAttachment(fixture, 'Images')
    await expect(fixture.locator('.composer .attachment-list')).toContainText('personal-idea.png')
    await message.fill('Remember this idea')
    await fixture.reload()
    await expect(message).toHaveValue('Remember this idea')
    await expect(fixture.locator('.composer .attachment-list')).toContainText('personal-idea.png')
    await fixture.evaluate(() => {
      Reflect.get(window.cohort, 'setSendBlocked')(true)
      Reflect.get(window.cohort, 'setSendError')('Synthetic send failed')
    })
    await fixture.getByRole('button', { name: 'Send message', exact: true }).click()
    const pending = fixture.locator('article[data-sending]')
    await expect(pending).toContainText('Remember this idea')
    await expect(pending.getByRole('img', { name: 'personal-idea.png' })).toBeVisible()
    await expect(fixture.locator('.composer .attachment-list')).toHaveCount(0)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(false))
    await expect(fixture.getByRole('alert')).toContainText('Synthetic send failed')
    await expect(pending).toHaveCount(0)
    await expect(fixture.getByRole('region', { name: 'Instant home' })).toBeVisible()
    await expect(message).toHaveValue('Remember this idea')
    await expect(fixture.locator('.composer .attachment-list')).toContainText('personal-idea.png')
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendError')(null))
    await fixture.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(message).toHaveValue('')
    const after = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(
      after.discussions.find((item) => item.projectId === 'personal')!.messages[0]!.attachments,
    ).toEqual([image.attachment])
  } finally {
    await fixture.close()
  }
})

test('Instant Terminal survives navigation, never takes focus on output, and closes naturally on exit', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 1)
  const fixture = await fixtureWindow(state)
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    expect(
      await fixture.evaluate(() => Reflect.get(window.cohort, 'terminalOperations')()),
    ).toEqual([])
    await openWorkspaceTool(fixture, 'Terminal')
    const host = fixture.locator('.terminal-host:visible')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    const pid = await host.getAttribute('data-terminal-pid')
    await expect(host.locator('.terminal-started-in')).toContainText(
      process.platform === 'win32' ? 'C:\\Users\\You' : '/Users/you',
    )
    const id = (await host.getAttribute('data-terminal-id'))!
    await message.fill('Stay focused on this')
    await fixture.evaluate(
      (id) => Reflect.get(window.cohort, 'emitTerminalOutput')(id, 'Background output\r\n'),
      id,
    )
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Stay focused on this')
    await fixture.screenshot({
      path: testInfo.outputPath('personal-terminal.png'),
      animations: 'disabled',
    })
    await fixture.getByRole('button', { name: 'Add workspace tool', exact: true }).click()
    await expect(
      fixture.getByRole('menu', { name: 'Workspace tools', exact: true }).getByRole('menuitem'),
    ).toHaveCount(1)
    await fixture.keyboard.press('Escape')
    const lifecycle = await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'terminalOperations')().filter((operation: { type: string }) =>
        ['start', 'close'].includes(operation.type),
      ),
    )
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    const search = fixture.getByRole('searchbox', { name: 'Search projects', exact: true })
    await expect(search).toBeFocused()
    await expect(host).toBeHidden()
    await fixture.evaluate(
      (id) =>
        Reflect.get(window.cohort, 'emitTerminalOutput')(id, 'Output while browsing projects\r\n'),
      id,
    )
    await expect(search).toBeFocused()
    await expect(fixture.locator('.composer textarea')).toHaveValue('Stay focused on this')
    expect(
      await fixture.evaluate(() =>
        Reflect.get(window.cohort, 'terminalOperations')().filter((operation: { type: string }) =>
          ['start', 'close'].includes(operation.type),
        ),
      ),
    ).toEqual(lifecycle)
    await selectRecentProject(fixture, state.projects[0]!.id)
    await expect(fixture.locator(`.terminal-host[data-terminal-pid="${pid}"]`)).toHaveCount(1)
    await fixture.getByRole('button', { name: 'Instant', exact: true }).click()
    await expect(message).toBeFocused()
    await expect(host).toHaveAttribute('data-terminal-pid', pid!)
    await expect(
      fixture.getByRole('button', { name: 'Choose source workspace', exact: true }),
    ).toHaveCount(0)
    await host.locator('.xterm-helper-textarea').focus()
    await fixture.evaluate((id) => Reflect.get(window.cohort, 'exitTerminal')(id), id)
    await expect(
      fixture.getByRole('tab', { name: /^Terminal(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(0)
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('')
  } finally {
    await fixture.close()
  }
})

test('Terminal exit on Project home does not reveal chat or steal the search focus', async () => {
  const fixture = await fixtureWindow(
    personalState(await page.evaluate(() => window.cohort.bootstrap())),
  )
  try {
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
    await openWorkspaceTool(fixture, 'Terminal')
    const id = (await fixture.locator('.terminal-host:visible').getAttribute('data-terminal-id'))!
    await fixture.getByRole('button', { name: 'Project', exact: true }).click()
    const search = fixture.getByRole('searchbox', { name: 'Search projects', exact: true })
    await expect(search).toBeFocused()
    await fixture.evaluate((id) => Reflect.get(window.cohort, 'exitTerminal')(id), id)
    await expect(
      fixture.getByRole('tab', { name: /^Terminal(?: \d+)?$/, includeHidden: true }),
    ).toHaveCount(0)
    await expect(search).toBeFocused()
    await expect(fixture.locator('.header-title')).toHaveText('Project')
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('Instant restores an expanded Terminal as running without stealing focus from the chat', async () => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await expect(message).toBeFocused()
    await message.fill('Return to this personal draft')
    await openWorkspaceTool(fixture, 'Terminal')
    const host = fixture.locator('.terminal-host:visible')
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    await expect
      .poll(() => fixture.evaluate(() => localStorage.getItem('cohort:workbench:v2')))
      .toContain('"terminal"')
    const splitPreferences = await fixture.evaluate(() =>
      localStorage.getItem('cohort:workbench:v2'),
    )
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect(message).toBeHidden()
    await expect
      .poll(() => fixture.evaluate(() => localStorage.getItem('cohort:workbench:v2')))
      .not.toBe(splitPreferences)
    await fixture.reload()
    await expect(host).toHaveAttribute('data-terminal-status', 'running')
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Return to this personal draft')
    const input = host.locator('.xterm-helper-textarea')
    await input.focus()
    const id = (await host.getAttribute('data-terminal-id'))!
    await fixture.evaluate(
      (id) => Reflect.get(window.cohort, 'emitTerminalOutput')(id, 'Manual terminal output\r\n'),
      id,
    )
    await expect(input).toBeFocused()
    await fixture.getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Return to this personal draft')
  } finally {
    await fixture.close()
  }
})

test('personal chat history stays uncluttered in both themes and compact widths', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()), 5)
  state.discussions.push({
    id: 'personal-history',
    projectId: 'personal',
    memberId: 'coordinator',
    title: 'A simpler weekly plan',
    titleSource: 'user',
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    contextFiles: [],
    status: 'idle',
    error: null,
    messages: [
      {
        id: 'question',
        role: 'user',
        memberId: null,
        recipientId: 'coordinator',
        content: 'Help me make a little room for focused work this week.',
        createdAt: 1,
        status: 'complete',
      },
      {
        id: 'answer',
        role: 'assistant',
        memberId: 'coordinator',
        content:
          'Start with **three priorities**, not a longer to-do list.\n\n1. Protect one quiet hour each morning.\n2. Group small tasks into a short afternoon block.\n3. Leave a little room for the unexpected.',
        createdAt: 2,
        status: 'complete',
      },
    ],
  })
  const fixture = await fixtureWindow(state)
  try {
    await fixture
      .getByRole('navigation', { name: 'Instant conversations', exact: true })
      .getByRole('button', { name: 'A simpler weekly plan', exact: true })
      .click()
    await expect(
      fixture.getByRole('region', { name: 'Recent workspaces', exact: true }),
    ).toHaveCount(0)
    await expect(fixture.locator('.sidebar-agents, .sidebar-team-entry')).toHaveCount(0)
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expect(fixture.locator('.header-title > strong')).toHaveCSS('overflow-x', 'clip')
      await expect(fixture.locator('.header-title > strong')).toHaveCSS('overflow-y', 'visible')
      await fixture.screenshot({
        path: testInfo.outputPath(`personal-chat-${theme}.png`),
        animations: 'disabled',
      })
    }
    await fixture.getByRole('button', { name: 'New chat', exact: true }).click()
    await setWorkspaceWidth(fixture, 580)
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
    await expect
      .poll(() =>
        fixture
          .locator('.workspace')
          .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      )
      .toBe(true)
    await fixture.screenshot({
      path: testInfo.outputPath('personal-home-compact.png'),
      animations: 'disabled',
    })
  } finally {
    await fixture.close()
  }
})

test('Instant exposes Skills, all built-in Tools, Tool permissions and Instant-scoped approvals', async ({}, testInfo) => {
  const state = personalState(await page.evaluate(() => window.cohort.bootstrap()))
  const libraryPlugins = [
    {
      id: 'skill-python-helper',
      name: 'Python Helper',
      type: 'skill' as const,
      enabled: true,
      directory: join(
        process.platform === 'win32' ? 'C:\\CohortData' : '/cohort-data',
        'plugins',
        'skills',
        'skill-python-helper',
      ),
    },
    {
      id: 'mcp-docs',
      name: 'Docs MCP',
      type: 'mcp' as const,
      enabled: true,
      transport: 'http' as const,
      url: 'https://docs.example.invalid/mcp',
      command: '',
      args: [],
      environment: [],
    },
  ]
  state.settings = {
    ...state.settings!,
    global: {
      ...state.settings!.global,
      plugins: libraryPlugins.map((plugin) => ({
        plugin,
        source: { type: 'manual' as const, location: 'fixture' },
        addedAt: 1,
      })),
    },
  }
  state.toolPolicies = [
    {
      projectId: 'personal',
      discussionId: null,
      mode: 'manual',
      grants: [{ toolId: 'builtin/shell', identity: 'shell-v1', approvedAt: 1 }],
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const modelControl = fixture.getByRole('button', {
      name: 'Configure model for cohort',
      exact: true,
    })
    await setAppearance(fixture, 'light')
    await modelControl.click()
    const settingsDialog = fixture.getByRole('dialog', { name: 'Agent settings', exact: true })
    await settingsDialog.getByRole('tab', { name: 'Skills', exact: true }).click()
    await expect(
      settingsDialog.getByRole('checkbox', { name: 'Use Python Helper' }),
    ).not.toBeChecked()
    await expect(
      settingsDialog.getByRole('button', { name: 'Select all', exact: true }),
    ).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-skills-popover-light.png'),
      animations: 'disabled',
    })
    await settingsDialog.getByRole('tab', { name: 'Tools', exact: true }).click()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use Docs MCP' })).not.toBeChecked()
    await expect(
      settingsDialog.getByRole('button', { name: 'Select all', exact: true }),
    ).toBeVisible()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use shell tools' })).toBeChecked()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use fetch tools' })).toBeChecked()
    await expect(
      settingsDialog.getByRole('checkbox', { name: 'Use filesystem tools' }),
    ).toBeChecked()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use git tools' })).toBeChecked()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use github tools' })).toBeChecked()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-tools-popover-light.png'),
      animations: 'disabled',
    })
    await fixture.keyboard.press('Escape')

    await setAppearance(fixture, 'dark')
    await modelControl.click()
    await settingsDialog.getByRole('tab', { name: 'Tools', exact: true }).click()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use Docs MCP' })).not.toBeChecked()
    await expect(settingsDialog.getByRole('checkbox', { name: 'Use shell tools' })).toBeChecked()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-tools-popover-dark.png'),
      animations: 'disabled',
    })
    await fixture.keyboard.press('Escape')

    const permissions = fixture.getByRole('button', {
      name: 'Tool permissions: Manual',
      exact: true,
    })
    await expect(permissions).toBeVisible()
    await permissions.click()
    const permissionsDialog = fixture.getByRole('dialog', { name: 'Tool permissions', exact: true })
    await expect(permissionsDialog.getByRole('heading', { name: 'Instant grants' })).toBeVisible()
    await expect(
      permissionsDialog.getByRole('button', { name: 'Revoke all Instant tool grants' }),
    ).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-permissions-popover-dark.png'),
      animations: 'disabled',
    })
    await fixture.keyboard.press('Escape')

    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    const discussionId = current.discussions.find((item) => item.projectId === 'personal')!.id
    current.approvals = [
      {
        id: 'instant-shell-approval',
        kind: 'permission',
        projectId: 'personal',
        discussionId,
        runId: 'run-1',
        memberId: 'coordinator',
        title: 'Run shell command',
        detail: 'uv run python "analyze.py"',
        choices: [],
        allowFreeform: false,
        tool: {
          toolId: 'builtin/shell',
          identity: 'shell-v1',
          scopes: ['once', 'discussion', 'project'],
          defaultScope: 'once',
        },
      },
    ]
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    const scopeSelect = fixture.getByRole('combobox', { name: 'Tool approval scope', exact: true })
    await expect(scopeSelect).toBeVisible()
    await scopeSelect.selectOption('project')
    await expect(
      fixture.getByRole('button', { name: 'Always allow in Instant', exact: true }),
    ).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('instant-approval-dark.png'),
      animations: 'disabled',
    })
    await setAppearance(fixture, 'light')
    await fixture.screenshot({
      path: testInfo.outputPath('instant-approval-light.png'),
      animations: 'disabled',
    })
  } finally {
    await fixture.close()
  }
})

test('native startup restores Instant without opening a folder and its offline Home terminal exits cleanly', async () => {
  await page.getByRole('button', { name: 'Instant', exact: true }).click()
  const draft = 'A quick idea without opening a folder'
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(draft)
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('cohort:ui:v2')))
    .toContain(draft)
  await application.close()
  await launch(null)
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(message).toBeFocused()
  await expect(message).toHaveValue(draft)
  const state = await page.evaluate(() => window.cohort.bootstrap())
  expect(state.activeProjectId).toBeNull()
  expect(state.personal!.team.members).toHaveLength(1)
  await expect(page.getByRole('region', { name: 'Instant home', exact: true })).toBeVisible()
  await expect(page.locator('.terminal-host')).toHaveCount(0)
  const home = join(data, 'account-home')
  const context = await page.evaluate(() => window.cohort.workbenchContext('personal'))
  expect(context.directory).toBe(await realpath(home))
  await openWorkspaceTool(page, 'Terminal')
  const host = page.locator('.terminal-host:visible')
  await expect(host).toHaveAttribute('data-terminal-status', 'running')
  const pid = Number(await host.getAttribute('data-terminal-pid'))
  expect(pid).toBeGreaterThan(0)
  await expect(host.locator('.terminal-emulator')).toContainText('PS ', { timeout: 20_000 })
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await expect
    .poll(async () => (await page.evaluate(() => window.cohort.bootstrap())).activeProjectId)
    .toBe(state.projects[0]!.id)
  await expect(host).toBeHidden()
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await expect(page.getByRole('searchbox', { name: 'Search projects', exact: true })).toBeFocused()
  await expect(host).toBeHidden()
  expect(() => process.kill(pid, 0)).not.toThrow()
  await page.getByRole('button', { name: 'Instant', exact: true }).click()
  await expect(message).toBeFocused()
  await expect(message).toHaveValue('')
  await expect(host).toHaveAttribute('data-terminal-pid', String(pid))
  const input = host.locator('.xterm-helper-textarea')
  await input.focus()
  await input.pressSequentially('exit')
  await input.press('Enter')
  await expect(
    page.getByRole('tab', { name: /^Terminal(?: \d+)?$/, includeHidden: true }),
  ).toHaveCount(0)
  await expect(message).toBeFocused()
  await expect(message).toHaveValue('')
  await expect(page.locator('.terminal-host')).toHaveCount(0)
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
        throw error
      }
    })
    .toBe(false)
})

test('native workspace-free picker attaches Instant images and immutable Context with no project permissions', async ({}, testInfo) => {
  const original = await page.evaluate(() => window.cohort.bootstrap())
  if (original.activeProjectId)
    await page.getByRole('button', { name: 'Instant', exact: true }).click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(message).toBeFocused()
  const imagePath = join(directory, 'instant-image.png')
  const designPath = join(directory, 'instant-design.png')
  const referencePath = join(directory, 'instant-reference.txt')
  const referenceContent = 'A reference explicitly selected for this Instant chat.'
  await writeFile(imagePath, Buffer.from(attachmentPng, 'base64'))
  await writeFile(designPath, Buffer.from(attachmentPng, 'base64'))
  await writeFile(referencePath, referenceContent)
  const source = original.projects[0]!
  const pickerDialog = await mockOpenDialog([
    [imagePath, designPath],
    [referencePath, join(source.workspace?.path ?? source.path, 'feature.ts')],
    null,
  ])
  try {
    await chooseComposerAttachment(page, 'Images')
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    await expect(page.locator('.composer [role="alert"]')).toHaveCount(0)
    await chooseComposerAttachment(page, 'Context files')
    const picker = page.getByRole('dialog', { name: 'Choose Context files', exact: true })
    const browse = picker.getByRole('button', { name: /Choose files from computer/ })
    await expect(browse).toBeFocused()
    await expect(picker.getByRole('searchbox')).toHaveCount(0)
    await expect(picker).not.toContainText('No source files')
    await browse.click()
    await expect(picker.locator('.context-results')).toHaveText('2/20 selected')
    await expect(picker.getByRole('checkbox')).toHaveCount(2)
    await picker.getByRole('button', { name: 'Apply selection', exact: true }).click()
    await expect(page.locator('.composer .attachment-item.file')).toHaveCount(2)
    await expect(page.locator('.context-chip')).toHaveCount(0)
    const snapshot = await page.evaluate(() => window.cohort.bootstrap())
    const discussion = snapshot.discussions.find((item) => item.projectId === 'personal')!
    expect(discussion.contextFiles).toEqual([])
    expect(discussion.contextAttachments?.map((attachment) => attachment.name)).toEqual([
      'instant-reference.txt',
      'feature.ts',
    ])
    expect(snapshot.personal!.name).toBe('Instant')
    expect(snapshot.personal!.team.tools?.builtins).toEqual([
      'filesystem',
      'fetch',
      'git',
      'github',
      'shell',
    ])
    expect(snapshot.personal!.team.members[0]!.tools?.builtins).toBeUndefined()
    for (const theme of ['light', 'dark']) {
      await setAppearance(page, theme)
      await chooseComposerAttachment(page, 'Context files')
      await expect(picker.locator('.context-results')).toHaveText('2/20 selected')
      await page.screenshot({
        path: testInfo.outputPath(`instant-context-${theme}.png`),
        animations: 'disabled',
      })
      await page.keyboard.press('Escape')
    }
    await rm(referencePath)
    await page.reload()
    await expect(message).toBeFocused()
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    await expect(page.locator('.composer .attachment-item.file')).toHaveCount(2)
    await page.getByRole('button', { name: 'Preview instant-reference.txt', exact: true }).click()
    await expect(
      page.getByRole('dialog', { name: 'Preview instant-reference.txt', exact: true }),
    ).toContainText(referenceContent)
    await page.keyboard.press('Escape')
    await chooseComposerAttachment(page, 'Images')
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    const calls = await pickerDialog.calls()
    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call.defaultPath).toBe(join(data, 'account-home'))
      expect(call.properties).toEqual(['openFile', 'multiSelections'])
    }
    expect(calls[0]!.filters).toEqual([
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
    ])
    expect(calls[1]!.title).toBe('Add Context files')
    await page.getByRole('button', { name: 'Instant', exact: true }).click()
    await expect(message).toHaveValue('')
    await expect(message).toBeFocused()
    await expect(page.locator('.composer .attachment-item')).toHaveCount(0)
    const fresh = (await page.evaluate(() => window.cohort.bootstrap())).discussions.find(
      (item) => item.projectId === 'personal' && !item.messages.length,
    )!
    expect(fresh.id).not.toBe(discussion.id)
    expect(fresh.contextFiles).toEqual([])
    expect(fresh.contextAttachments ?? []).toEqual([])
  } finally {
    await pickerDialog.restore()
    if (original.activeProjectId) {
      await selectRecentProject(page, original.activeProjectId)
      await expect
        .poll(async () => (await page.evaluate(() => window.cohort.bootstrap())).activeProjectId)
        .toBe(original.activeProjectId)
      await expect(
        page
          .locator('.workspace-header')
          .getByRole('button', { name: 'Choose source workspace', exact: true }),
      ).toBeVisible()
      await expect(page.locator('.sidebar .branch-line, .sidebar .change-count')).toHaveCount(0)
    }
  }
})

test('native Project folder browsing can cancel or open a new non-Git folder', async () => {
  await page.getByRole('button', { name: 'Instant', exact: true }).click()
  await page.addInitScript(() => {
    const saved = localStorage.getItem('cohort:ui:v2')
    if (!saved) return
    const parsed = JSON.parse(saved) as Record<string, unknown>
    delete parsed.lastProjectId
    localStorage.setItem('cohort:ui:v2', JSON.stringify(parsed))
  })
  await page.reload()
  const message = page.locator('.composer textarea')
  await expect(message).toBeFocused()
  await message.fill('Keep this until I choose a folder')
  const before = await page.evaluate(() => window.cohort.bootstrap())
  const folder = await mkdtemp(join(tmpdir(), 'cohort-instant-folder-'))
  const canonical = await realpath(folder)
  await writeFile(join(folder, 'notes.txt'), 'A folder that is not managed by Git.')
  const picker = await mockOpenDialog([null, [folder], null, [folder]])
  try {
    await openFolderPicker(page)
    const projectTab = page.getByRole('button', { name: 'Project', exact: true })
    await expect(projectTab).toBeEnabled()
    await expect(projectTab).toHaveAttribute('aria-current', 'page')
    const recents = page.getByRole('region', { name: 'Recent workspaces', exact: true })
    await expect(recents).toBeVisible()
    await expect(message).toBeHidden()
    await expect(message).toHaveValue('Keep this until I choose a folder')
    const cancelled = await page.evaluate(() => window.cohort.bootstrap())
    expect(cancelled.activeProjectId).toBe(before.activeProjectId)
    expect(cancelled.projects).toEqual(before.projects)
    expect(cancelled.recentWorkspaces).toEqual(before.recentWorkspaces)
    await openFolderPicker(page)
    await expect(page.locator('.header-title')).toContainText(basename(folder))
    await expect(projectTab).toBeEnabled()
    const opened = await page.evaluate(() => window.cohort.bootstrap())
    const project = opened.projects.find((item) => item.id === opened.activeProjectId)!
    expect(project.path).toBe(canonical)
    expect(project.workspace?.path).toBe(canonical)
    expect(project.branch).toBeNull()
    expect(opened.recentWorkspaces?.[0]?.path).toBe(canonical)
    await expect(recents).toBeHidden()
    await projectTab.click()
    await expect(
      recents.getByRole('button', { name: `Open ${basename(folder)}`, exact: true }),
    ).toHaveAttribute('aria-current', 'page')
    await openFolderPicker(page)
    await expect(projectTab).toBeEnabled()
    await expect(recents).toBeVisible()
    expect((await page.evaluate(() => window.cohort.bootstrap())).activeProjectId).toBe(project.id)
    await openFolderPicker(page)
    await expect(projectTab).toBeEnabled()
    await expect(recents).toBeHidden()
    const reopened = await page.evaluate(() => window.cohort.bootstrap())
    expect(reopened.activeProjectId).toBe(project.id)
    expect(reopened.projects.find((item) => item.id === project.id)!.lastOpenedAt).not.toBe(
      project.lastOpenedAt,
    )
    const calls = await picker.calls()
    expect(calls).toHaveLength(4)
    for (const call of calls) {
      expect(call.properties).toContain('openDirectory')
      expect(call.properties).not.toContain('openFile')
    }
  } finally {
    await picker.restore()
    await page.getByRole('button', { name: 'Instant', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Instant home', exact: true })).toBeVisible()
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
})
