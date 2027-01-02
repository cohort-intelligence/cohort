import { chooseRecipient, openRoster } from '../support/settings'
import { expect, test } from '@playwright/test'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setAppearance } from '../support/settings'
import type { WorkspaceCommand } from '../../src/shared/contracts'
import { selectRecentProject } from '../support/project-navigation'
import { openWorkspaceTool } from '../support/workbench'
import { StoragePaths } from '../../src/main/storage/paths'
import { WorkspaceStore } from '../../src/main/workspace/store'
import {
  directory,
  data,
  application,
  page,
  initialStatus,
  rendererErrors,
  attachmentPng,
  mockOpenDialog,
  chooseComposerAttachment,
  transferImage,
  sourceStatus,
  launch,
  renameTopic,
  selectTopic,
  newTopic,
  interactionState,
  fixtureWindow,
  readingHistory,
  waitForMinimumViewport,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('real window enforces isolation and shared recipient drafts and independent topic drafts across restart', async () => {
  const isolated = await application.evaluate(({ BrowserWindow }) => {
    return BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScriptInIsolatedWorld(999, [
      {
        code: 'typeof window.cohort === "undefined"',
      },
    ])
  })
  expect(isolated).toBe(true)
  const sandboxed = await application.evaluate(
    ({ app }) => app.getAppMetrics().find((process) => process.type === 'Tab')?.sandboxed,
  )
  if (process.platform === 'win32' || process.platform === 'darwin') expect(sandboxed).toBe(true)
  expect(await page.evaluate(() => typeof window.cohort.command)).toBe('function')
  expect(await page.evaluate(() => typeof Reflect.get(window, 'require'))).toBe('undefined')
  await newTopic('Architecture', 'empty')
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Architecture draft stays here')
  await newTopic('Status filtering')
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Independent feature draft')
  await selectTopic('Architecture')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Architecture draft stays here',
  )
  await expect(page.locator('.composer-recipient')).toHaveCount(0)
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const team = snapshot.projects[0]!.team
  const observer = {
    id: 'observer',
    name: 'Observer',
    prompt: 'Inspect the fixture without editing it.',
    model: null,
    plugins: [],
  }
  await page.evaluate(
    ({ projectId, team }) =>
      window.cohort.command({
        type: 'save-team',
        projectId,
        team,
        acknowledgePluginRisk: false,
      }),
    {
      projectId: snapshot.activeProjectId!,
      team: { ...team, members: [...team.members, observer] },
    },
  )
  await expect(page.getByRole('button', { name: 'Project Team (2)' })).toBeVisible()
  await expect((await openRoster(page)).getByRole('tab', { name: 'Observer' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.composer-recipient')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Close .* tab$/ })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Discussion member' })).toHaveCount(0)
  await page.keyboard.press('Control+Tab')
  await expect(page.locator('.composer-recipient')).toHaveText('@Observer')
  await expect(page.locator('.discussion-row[aria-current="page"]')).toHaveText('Architecture')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Architecture draft stays here',
  )
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Observer architecture draft')
  await selectTopic('Status filtering')
  await expect(page.locator('.composer-recipient')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Independent feature draft',
  )
  await renameTopic('Feature work')
  await newTopic('Shortcut topic', 'shortcut')
  await selectTopic('Feature work')
  await application.close()
  await launch()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Independent feature draft',
  )
  await selectTopic('Architecture')
  await chooseRecipient(page, 'Observer')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Observer architecture draft',
  )
  await page.evaluate(
    ({ projectId, team }) =>
      window.cohort.command({
        type: 'save-team',
        projectId,
        team,
        acknowledgePluginRisk: false,
      }),
    { projectId: snapshot.activeProjectId!, team },
  )
  await expect(page.getByRole('button', { name: 'Project Team (1)' })).toBeVisible()
  await expect(page.locator('.composer-recipient')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Observer architecture draft',
  )
  await selectTopic('Feature work')
  expect(await sourceStatus()).toBe(initialStatus)
})

test('Workspace Tools open Files and Git Diffs without duplicate sidebar shortcuts', async ({}, testInfo) => {
  const sidebar = page.locator('.sidebar')
  await expect(
    sidebar.getByRole('button', { name: /^(Project files|Git Diffs)/, includeHidden: true }),
  ).toHaveCount(0)
  await expect(sidebar.getByText(/^Code state:/)).toHaveCount(0)
  await expect(sidebar.getByRole('tablist', { name: 'Project Team', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('navigation', { name: 'Project discussions' })).toBeInViewport()

  const tools = page.getByRole('button', { name: 'Workspace tools', exact: true })
  const menu = page.getByRole('menu', { name: 'Workspace tools', exact: true })
  await expect(page.getByRole('button', { name: 'Structure', exact: true })).toHaveCount(0)
  await tools.click()
  await menu.getByRole('menuitem', { name: /^Files/ }).click()
  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('tree', { name: 'Project files' })).toContainText('feature.ts')
  await page.getByRole('button', { name: 'Close Files tab', exact: true }).click()
  await tools.click()
  await menu.getByRole('menuitem', { name: /^Git Diffs/ }).click()
  await expect(page.getByRole('tab', { name: 'Git Diffs', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('region', { name: 'Git Diffs', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Evidence views' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Index project', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => Object.hasOwn(window.cohort, 'graph'))).toBe(false)
  await page.getByRole('button', { name: 'Close Git Diffs tab', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('project-sidebar.png') })
  expect(await sourceStatus()).toBe(initialStatus)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(rendererErrors).toEqual([])
})

test('discussions have no topic-tab limit and archive retains records and Agent selection', async () => {
  for (let index = 0; index < 11; index++) await newTopic(`Topic ${index}`)
  await expect(page.getByRole('button', { name: 'Project Team (1)' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add topic tab' })).toHaveCount(0)
  await expect(
    page.locator('.sidebar').getByRole('button', { name: 'New discussion', exact: true }),
  ).toBeEnabled()
  await selectTopic('Topic 0')
  const topicRow = page
    .getByRole('navigation', { name: 'Project discussions' })
    .locator('.discussion-item')
    .filter({ has: page.getByRole('button', { name: 'Topic 0', exact: true }) })
  await topicRow.hover()
  await topicRow
    .getByRole('button', { name: 'Discussion actions for Topic 0', exact: true })
    .click()
  await page.getByRole('menuitem', { name: 'Archive discussion', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(
    page
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: 'Topic 0', exact: true }),
  ).toHaveCount(0)
  const state = await new WorkspaceStore(data).load()
  expect(state.discussions.find((discussion) => discussion.title === 'Topic 0')!.archived).toBe(
    true,
  )
  expect(await sourceStatus()).toBe(initialStatus)
})

test('composer shows the actual recipient before and after typing', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  const discussion = state.discussions[0]!
  state.agentRuns = []
  const recipients = [
    source.team.members.find((member) => member.id === 'coordinator')!,
    source.team.members.find((member) => member.id === 'reviewer')!,
  ]
  const fixture = await fixtureWindow(state)
  try {
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const recipientLabel = fixture.locator('.composer-recipient')
    await expect(fixture.locator('.composer-footnote')).toHaveCount(0)
    await expect(
      fixture.getByText('Discussions cannot edit source files.', { exact: true }),
    ).toHaveCount(0)
    const capture = async (name: string) => {
      const dir = process.env.COHORT_REVIEW_SCREENSHOTS_DIR
      if (dir) await fixture.screenshot({ path: join(dir, `${name}.png`) })
    }
    await setAppearance(fixture, 'light')
    await expect(recipientLabel).toHaveCount(0)
    await capture('01-default')
    await message.fill('Keep this draft @rev')
    await message.press('Tab')
    await expect(message).toHaveValue('Keep this draft ')
    await recipientLabel.click()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Keep this draft ')
    await expect(recipientLabel).toHaveCount(0)
    await message.fill('@rev')
    await message.press('Enter')
    await expect(recipientLabel).toHaveText('@Reviewer')
    await message.press('Backspace')
    await expect(recipientLabel).toHaveCount(0)
    for (const recipient of recipients) {
      if (recipient.id !== source.team.coordinatorId) {
        await setAppearance(fixture, 'dark')
        await fixture.setViewportSize({ width: 840, height: 720 })
        await message.pressSequentially('@rev')
        await expect(fixture.getByRole('option', { name: /^Reviewer/ })).toBeVisible()
        await capture('02-suggestions')
        await message.press('Enter')
        await expect(message).toHaveValue('')
        await expect(recipientLabel).toHaveText(`@${recipient.name}`)
      }
      await message.fill(`Message for ${recipient.name}.`)
      if (recipient.id !== source.team.coordinatorId) await capture('03-addressed')
      const send = fixture.getByRole('button', { name: 'Send message', exact: true })
      const description = `Send to ${recipient.name} Enter sends; Shift+Enter adds a new line.`
      await expect(message).toHaveAccessibleDescription(description)
      await expect(send).toHaveAttribute('title', 'Enter sends; Shift+Enter adds a new line.')
      await expect(send).toHaveAccessibleDescription(description)
      await send.click()
      await expect(message).toHaveValue('')
      await expect(recipientLabel).toHaveCount(0)
      await expect(message).toHaveAccessibleDescription(/^Send to Coordinator/)
    }
    await capture('04-reset')
    const commands = await fixture.evaluate(
      () => Reflect.get(window.cohort, 'commands')() as WorkspaceCommand[],
    )
    expect(commands.filter((command) => command.type !== 'save-appearance')).toEqual(
      recipients.map((recipient) =>
        expect.objectContaining({
          type: 'send',
          discussionId: discussion.id,
          memberId: recipient.id,
          content: `Message for ${recipient.name}.`,
        }),
      ),
    )
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(
      current.discussions[0]!.messages.filter((message) => message.role === 'user').map(
        (message) => message.recipientId,
      ),
    ).toEqual(recipients.map((recipient) => recipient.id))
  } finally {
    await fixture.close()
  }

  const singleAgentState = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  singleAgentState.agentRuns = []
  const coordinatorOnly = singleAgentState.projects[0]!.team.members.find(
    (member) => member.id === 'coordinator',
  )!
  singleAgentState.projects[0]!.team.members = [coordinatorOnly]
  const singleFixture = await fixtureWindow(singleAgentState)
  try {
    const message = singleFixture.getByRole('textbox', { name: 'Message', exact: true })
    const send = singleFixture.getByRole('button', { name: 'Send message', exact: true })
    await expect(singleFixture.locator('.composer-recipient')).toHaveCount(0)
    await expect(message).toHaveAttribute(
      'placeholder',
      'Describe a task, bug, or question, or type / for commands...',
    )
    await message.fill('Message for single Coordinator.')
    await expect(singleFixture.locator('.composer-recipient')).toHaveCount(0)
    const guidance = 'Enter sends; Shift+Enter adds a new line.'
    await expect(message).toHaveAccessibleDescription(guidance)
    await expect(send).toHaveAccessibleDescription(guidance)
  } finally {
    await singleFixture.close()
  }
})

test('Enter and Send show one message before the desktop acknowledges it', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.messages = readingHistory('coordinator')
  topic.messages.at(-1)!.content =
    'I can check how the status filter handles empty values without editing the project.'
  const fixture = await fixtureWindow(state)
  try {
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    await setAppearance(fixture, 'light')
    await fixture.getByRole('button', { name: topic.title, exact: true }).click()
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const send = fixture.getByRole('button', { name: 'Send message', exact: true })
    const jump = fixture.getByRole('button', { name: 'Jump to latest', exact: true })
    const text = 'Check the filter before changing any files.'
    const messages = fixture.locator('article.message.user').filter({ hasText: text })
    const status = fixture.locator('.conversation-dock [role="status"]')
    const area = fixture.locator('.conversation-scroll')
    const scrollTop = () => area.evaluate((element) => element.scrollTop)
    const storedCount = () =>
      fixture.evaluate(
        async (id) =>
          (await window.cohort.bootstrap()).discussions
            .find((item) => item.id === id)!
            .messages.filter((message) => message.role === 'user').length,
        topic.id,
      )
    const sendCount = () =>
      fixture.evaluate(
        () =>
          Reflect.get(window.cohort, 'commands')().filter(
            (command: WorkspaceCommand) => command.type === 'send',
          ).length,
      )
    for (const [index, submit] of [() => composer.press('Enter'), () => send.click()].entries()) {
      if (index === 1) await fixture.emulateMedia({ reducedMotion: 'reduce' })
      await fixture.evaluate(() => {
        Reflect.get(window.cohort, 'setSendBlocked')(true)
        Reflect.get(window.cohort, 'setSendReplyBlocked')(true)
      })
      await composer.fill(text)
      await area.evaluate((element) => (element.scrollTop = 80))
      await expect(jump).toBeVisible()
      await submit()
      const current = messages.nth(index)
      await expect(current).toBeInViewport({ timeout: 1_500 })
      await expect(messages).toHaveCount(index + 1)
      await expect(current.getByText('Sending…', { exact: true })).toBeInViewport({ ratio: 1 })
      if (index === 1) await expect(current).toHaveCSS('animation-name', 'none')
      await expect(status).toHaveText('Sending message…')
      await expect(composer).toHaveValue('')
      await expect(composer).toBeFocused()
      await expect(composer).not.toBeEditable()
      await expect(send).toBeDisabled()
      await expect(jump).toHaveCount(0)
      await composer.press('Enter')
      expect(await sendCount()).toBe(index + 1)
      expect(await storedCount()).toBe(index)
      if (index === 0) {
        await fixture.screenshot({
          path: testInfo.outputPath('chat-sending.png'),
          animations: 'disabled',
        })
        await fixture
          .getByRole('button', { name: state.discussions[1]!.title, exact: true })
          .click()
        await expect(messages).toHaveCount(0)
        await fixture.getByRole('button', { name: topic.title, exact: true }).click()
        await expect(current).toBeInViewport()
      } else {
        await area.evaluate((element) => (element.scrollTop = 80))
        await expect(jump).toBeVisible()
      }
      await current.evaluate((element) => element.setAttribute('data-preview-node', 'true'))
      await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(false))
      await expect.poll(storedCount).toBe(index + 1)
      await expect(current).toHaveAttribute('data-timeline-id', /^context:fixture:input:/)
      await expect(current).toHaveAttribute('data-preview-node', 'true')
      await expect(current.getByText('Sending…', { exact: true })).toHaveCount(0)
      await expect(messages).toHaveCount(index + 1)
      await expect(composer).not.toBeEditable()
      await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendReplyBlocked')(false))
      await expect(composer).toBeEditable()
      if (index === 0) {
        await expect(current).toBeInViewport()
        await fixture.screenshot({
          path: testInfo.outputPath('chat-accepted.png'),
          animations: 'disabled',
        })
      } else await expect.poll(scrollTop).toBe(80)
    }
  } finally {
    await fixture.close()
  }
})

test('Project Team is shared across topics and keeps the recipient visible in a narrow window', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  const otherTopic = state.discussions[1]!
  const reviewerName = `Reviewer ${'W'.repeat(70)}`
  state.projects[0]!.team.members.find((member) => member.id === 'reviewer')!.name = reviewerName
  for (let index = 0; index < 18; index++)
    state.discussions.push({
      ...topic,
      id: `sidebar-topic-${index}`,
      title: `Sidebar topic ${index + 1}`,
    })
  const fixture = await fixtureWindow(state)
  try {
    const nativeWindow = await application.browserWindow(fixture)
    const viewport = await nativeWindow.evaluate((window) => {
      window.setSize(900, 620)
      const [width, height] = window.getContentSize()
      return { width, height }
    })
    await waitForMinimumViewport(fixture, viewport)
    await fixture.getByRole('separator', { name: 'Resize project navigation' }).press('End')
    const sidebar = fixture.locator('.sidebar')
    const discussions = sidebar.getByRole('navigation', { name: 'Project discussions' })
    const currentTopic = discussions.getByRole('button', { name: topic.title, exact: true })
    await currentTopic.click()
    await expect
      .poll(() => discussions.evaluate((element) => element.scrollHeight - element.clientHeight))
      .toBeGreaterThan(0)
    const team = fixture.getByRole('tablist', { name: 'Project Team', exact: true })
    await fixture.screenshot({ path: testInfo.outputPath('project-sidebar-minimum.png') })
    await expect(discussions).toBeInViewport({ ratio: 1 })
    await expect(sidebar.getByRole('tablist', { name: 'Project Team' })).toHaveCount(0)
    const coordinator = team.getByRole('tab', { name: 'Coordinator', exact: true })
    const implementer = team.getByRole('tab', { name: 'Implementer', exact: true })
    const reviewer = team.getByRole('tab', { name: reviewerName, exact: true })
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const recipientLabel = fixture.locator('.composer-recipient')
    const draft = 'Draft for this discussion and Reviewer only.'
    await openRoster(fixture)
    await expect(coordinator).toBeVisible()
    await expect(implementer).toBeVisible()
    await expect(reviewer).toBeVisible()
    await chooseRecipient(fixture, reviewerName)
    await expect(currentTopic).toHaveAttribute('aria-current', 'page')
    await composer.fill(draft)
    await expect(recipientLabel).toHaveText(`@${reviewerName}`)
    await expect(recipientLabel).toBeInViewport()
    expect(await recipientLabel.evaluate((label) => label.scrollWidth - label.clientWidth)).toBe(0)

    await discussions.getByRole('button', { name: otherTopic.title, exact: true }).click()
    await expect(recipientLabel).toHaveCount(0)
    await expect(composer).toHaveValue('')
    await currentTopic.click()
    await expect(composer).toHaveValue(draft)
    await composer.evaluate((element) => element.setAttribute('data-retained-composer', 'true'))

    const manage = fixture.getByRole('button', { name: 'Team settings', exact: true })
    await openRoster(fixture)
    await manage.click()
    const settings = fixture.locator('.settings-page')
    await expect(settings.getByRole('tab', { name: /^Repository/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(settings.getByRole('tabpanel', { name: 'Agent Team', exact: true })).toBeVisible()
    await expect(team).toBeHidden()
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(fixture.locator('.project-team-trigger')).toBeVisible()
    await expect(recipientLabel).toHaveCount(0)

    const collapse = sidebar.getByRole('button', {
      name: 'Collapse project navigation',
      exact: true,
    })
    const rail = fixture.getByRole('complementary', {
      name: 'Collapsed project navigation',
      exact: true,
    })
    await chooseRecipient(fixture, reviewerName)
    await composer.evaluate((element) => element.setAttribute('data-retained-composer', 'true'))
    await collapse.click()
    await expect(rail).toBeVisible()
    await expect(recipientLabel).toHaveText(`@${reviewerName}`)
    await expect(recipientLabel).toBeInViewport()
    await expect(composer).toHaveValue(draft)
    await expect(rail.getByRole('button', { name: 'Show Project Team' })).toHaveCount(0)
    await rail.getByRole('button', { name: 'Expand project navigation' }).press('Enter')
    await expect(currentTopic).toHaveAttribute('aria-current', 'page')
    await fixture.screenshot({ path: testInfo.outputPath('sidebar-discussions-expanded.png') })

    const filter = fixture.getByRole('textbox', { name: 'Filter project files', exact: true })
    await openWorkspaceTool(fixture, 'Files')
    await expect(composer).toBeHidden()
    await filter.fill('feature')
    await fixture.getByRole('button', { name: 'Hide workspace tools', exact: true }).click()
    await expect(recipientLabel).toHaveText(`@${reviewerName}`)
    await expect(composer).toHaveValue(draft)
    await expect(composer).toHaveAttribute('data-retained-composer', 'true')
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
    await openWorkspaceTool(fixture, 'Files')
    await expect(filter).toHaveValue('feature')

    await collapse.click()
    const project = rail.getByRole('button', { name: 'Project', exact: true })
    await project.press('Enter')
    const recents = fixture.getByRole('region', { name: 'Recent workspaces', exact: true })
    await expect(recents).toBeVisible()
    await expect(rail).toBeVisible()
    await expect(recents.getByRole('searchbox', { name: 'Search projects' })).toBeFocused()
    await expect(fixture.locator('.composer textarea')).toHaveValue(draft)
    await fixture.screenshot({ path: testInfo.outputPath('sidebar-project-stays-collapsed.png') })
  } finally {
    await fixture.close()
  }
})

test('conversational planning drafts survive navigation, themes, minimum size and reload', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  const other = state.projects[1]!
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const goal = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const draft = 'Refine the status filter.\nSuggested file: feature.ts'
    await goal.fill(draft)
    const nativeWindow = await application.browserWindow(fixture)
    const originalSize = await nativeWindow.evaluate((window) => {
      const size = window.getSize()
      window.setSize(900, 620)
      return size
    })
    await waitForMinimumViewport(fixture)
    for (const appearance of ['light', 'dark']) {
      await setAppearance(fixture, appearance)
      await expect(goal).toHaveValue(draft)
      await expect(fixture.getByRole('dialog')).toHaveCount(0)
      const send = fixture.getByRole('button', { name: 'Send message', exact: true })
      await send.scrollIntoViewIfNeeded()
      const bounds = await send.boundingBox()
      const viewport = await fixture.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      expect(bounds).not.toBeNull()
      expect(bounds!.width).toBeGreaterThan(0)
      expect(bounds!.height).toBeGreaterThan(0)
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.y).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
      expect(
        await send.evaluate((button) => {
          const bounds = button.getBoundingClientRect()
          return button.contains(
            document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
          )
        }),
      ).toBe(true)
      await expect
        .poll(() => fixture.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBe(0)
      await fixture.screenshot({
        path: testInfo.outputPath(`conversation-planning-minimum-${appearance}.png`),
      })
    }
    await nativeWindow.evaluate((window, size) => window.setSize(size[0]!, size[1]!), originalSize)
    await selectRecentProject(fixture, other.id)
    await expect(goal).toHaveValue('')
    await goal.fill('Different project goal')
    await selectRecentProject(fixture, source.id)
    await fixture.getByRole('button', { name: 'Running UX topic', exact: true }).click()
    await expect(goal).toHaveValue('')
    await fixture.getByRole('button', { name: 'Current UX topic', exact: true }).click()
    await fixture.reload()
    await expect(goal).toHaveValue(draft)
    await expect(fixture.getByRole('dialog')).toHaveCount(0)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  } finally {
    await fixture.close()
  }
})

test('native attachment picker uses OS multiselect and persists validated images and external references', async () => {
  await newTopic()
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const source = snapshot.projects.find((item) => item.id === snapshot.activeProjectId)!
  const screenshotPath = join(directory, 'native-screen.png')
  const designPath = join(directory, 'native-design.png')
  const referencePath = join(directory, 'native-reference.txt')
  const freshSourceFile = join(source.workspace?.path ?? source.path, 'fresh-context.ts')
  await writeFile(screenshotPath, Buffer.from(attachmentPng, 'base64'))
  await writeFile(designPath, Buffer.from(attachmentPng, 'base64'))
  await writeFile(referencePath, 'External native reference')
  await writeFile(freshSourceFile, 'export const fresh = true\n')
  const pickerDialog = await mockOpenDialog([
    [screenshotPath, designPath],
    [join(source.workspace?.path ?? source.path, 'feature.ts'), referencePath],
    null,
  ])
  try {
    await chooseComposerAttachment(page, 'Images')
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    await chooseComposerAttachment(page, 'Context files')
    const picker = page.getByRole('dialog', { name: 'Choose Context files', exact: true })
    await expect(
      picker.getByRole('checkbox', { name: 'fresh-context.ts', exact: true }),
    ).toBeVisible()
    await rm(freshSourceFile, { force: true })
    await picker.getByRole('button', { name: /Choose files from computer/ }).click()
    await expect(picker.locator('.context-results')).toContainText('2/20')
    await picker.getByRole('button', { name: 'Apply selection', exact: true }).click()
    await expect(page.locator('.context-chip')).toContainText('feature.ts')
    await page.getByRole('button', { name: 'Preview native-reference.txt', exact: true }).click()
    const preview = page.getByRole('dialog', { name: 'Preview native-reference.txt', exact: true })
    await expect(preview).toContainText('External native reference')
    await page.keyboard.press('Escape')
    await rm(referencePath)
    await page.reload()
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    await page.getByRole('button', { name: 'Preview native-reference.txt', exact: true }).click()
    await expect(preview).toContainText('External native reference')
    await page.keyboard.press('Escape')
    await chooseComposerAttachment(page, 'Images')
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(2)
    const calls = await pickerDialog.calls()
    expect(calls[0]).toMatchObject({
      properties: ['openFile', 'multiSelections'],
      defaultPath: source.workspace?.path ?? source.path,
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    expect(calls[1]).toMatchObject({ properties: ['openFile', 'multiSelections'] })
    await expect(
      page.evaluate(
        ({ discussionId }) =>
          window.cohort.importImages(discussionId, [
            {
              name: 'corrupt.png',
              data: btoa(String.fromCharCode(0x89) + 'PNG\r\n\x1a\n' + '\0'.repeat(16)),
            },
          ]),
        { discussionId: snapshot.discussions.at(-1)!.id },
      ),
    ).rejects.toThrow(/decode|valid image/i)
    const beforePaste = await page.locator('.composer .attachment-item.image').count()
    await transferImage(page, 'paste', 'native-paste.png')
    await expect(page.locator('.composer .attachment-item.image')).toHaveCount(beforePaste + 1)
    await page
      .getByRole('button', { name: 'Remove attachment native-screen.png', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Remove attachment native-design.png', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Remove attachment native-paste.png', exact: true })
      .click()
    expect(await sourceStatus()).toBe(initialStatus)
  } finally {
    await rm(freshSourceFile, { force: true })
    await pickerDialog.restore()
  }
})

test('minimum native window fits its actual content viewport without clipping controls', async () => {
  const state = await page.evaluate(() => window.cohort.bootstrap())
  const empty = await fixtureWindow({
    ...state,
    discussions: [],
    connection: {
      ...state.connection,
      status: 'disconnected',
      authenticated: false,
      error: null,
    },
  })
  try {
    const window = await application.browserWindow(empty)
    await window.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(empty)
    await expect
      .poll(() => empty.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBe(0)
    await expect(
      empty.getByText('Local histories / explicit permissions', { exact: true }),
    ).toHaveCount(0)
    const collapse = empty
      .locator('.sidebar-footer')
      .getByRole('button', { name: 'Collapse project navigation', exact: true })
    await expect(collapse).toBeVisible()
    await expect(collapse).toBeEnabled()
    const footer = await empty.locator('.sidebar-footer').boundingBox()
    const viewport = await empty.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    expect(footer).not.toBeNull()
    expect(footer!.x + footer!.width).toBeLessThanOrEqual(viewport.width)
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(viewport.height)
    for (const tool of ['Files', 'Git Diffs'] as const) {
      await openWorkspaceTool(empty, tool)
      await expect(empty.getByRole('tab', { name: tool, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await empty.getByRole('button', { name: `Close ${tool} tab`, exact: true }).click()
    }
  } finally {
    await empty.close()
  }
  const activeDiscussion = state.discussions.find(
    (item) => item.projectId === state.activeProjectId && !item.archived,
  )
  if (activeDiscussion) await selectTopic(activeDiscussion.title)
  else await newTopic()
  const nativeWindow = await application.browserWindow(page)
  const original = await nativeWindow.evaluate((window) => {
    const original = window.getSize()
    window.setSize(900, 620)
    return original
  })
  try {
    const minimumViewport = await nativeWindow.evaluate((window) => {
      const [width, height] = window.getContentSize()
      return { width, height }
    })
    await waitForMinimumViewport(page, minimumViewport)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
      .toBe(0)
    await expect(page.locator('.project-team-trigger')).toBeInViewport()
    const checkLayout = async (selector: string): Promise<void> => {
      const bounds = await page.evaluate((selector) => {
        const tools = selector === '.workbench-pane'
        const selectors = [
          selector,
          '.sidebar-collapse-button',
          '[aria-label="Settings"]',
          tools ? '.workbench-header' : '.workspace-header .header-actions',
        ]
        if (tools) selectors.push('[aria-label="Back to conversation"]')
        else
          selectors.push(
            '.discussion-list',
            '.composer textarea',
            '[aria-label="Send message"]',
            '.workspace-header button[aria-label="Workspace tools"]',
          )
        return {
          width: innerWidth,
          height: innerHeight,
          documentWidth: document.documentElement.scrollWidth,
          boxes: selectors.map((selector) => {
            const element = document.querySelector(selector)
            if (!element) throw new Error(`Minimum-window control is missing: ${selector}`)
            const box = element.getBoundingClientRect()
            return {
              selector,
              left: box.left,
              right: box.right,
              top: box.top,
              bottom: box.bottom,
              width: box.width,
              height: box.height,
            }
          }),
        }
      }, selector)
      expect(bounds.width).toBeLessThanOrEqual(900)
      expect(bounds.documentWidth).toBe(bounds.width)
      for (const box of bounds.boxes) {
        expect(box.width, box.selector).toBeGreaterThan(0)
        expect(box.height, box.selector).toBeGreaterThan(0)
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThanOrEqual(bounds.width)
        expect(box.top).toBeGreaterThanOrEqual(0)
        expect(box.bottom).toBeLessThanOrEqual(bounds.height)
      }
    }
    await checkLayout('.conversation-dock')
    await openWorkspaceTool(page, 'Files')
    await expect(page.getByRole('complementary', { name: 'Workspace tools' })).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Back to conversation', exact: true }),
    ).toBeVisible()
    await expect(page.locator('.conversation-scroll')).toBeHidden()
    await checkLayout('.workbench-pane')
    await page.getByRole('button', { name: 'Close Files tab', exact: true }).click()
  } finally {
    await nativeWindow.evaluate((window, size) => {
      window.setSize(size[0]!, size[1]!)
    }, original)
  }
})

test('Project Team hover and right-click menu configures, renames, duplicates and removes Agents', async ({}, testInfo) => {
  await setAppearance(page, 'dark')
  const base = await page.evaluate(() => window.cohort.bootstrap())
  if (!base.discussions.some((d) => d.projectId === base.activeProjectId && !d.archived))
    await newTopic('Roster')
  const originalTeam = base.projects[0]!.team
  const reviewer = {
    id: 'reviewer-menu-test',
    name: 'Reviewer',
    prompt: 'Review diffs and verify edge cases.',
    model: null,
    plugins: [],
  }
  await page.evaluate(
    ({ projectId, team }) =>
      window.cohort.command({
        type: 'save-team',
        projectId,
        team,
        acknowledgePluginRisk: false,
      }),
    {
      projectId: base.activeProjectId!,
      team: { ...originalTeam, members: [...originalTeam.members, reviewer] },
    },
  )
  try {
    const team = page.getByRole('tablist', { name: 'Project Team', exact: true })
    const coordinatorTab = team.getByRole('tab', { name: 'Coordinator', exact: true })
    await chooseRecipient(page, 'Coordinator')
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const coordinatorDraft = 'Keep this Coordinator draft intact.'
    await composer.fill(coordinatorDraft)

    const reviewerItem = team
      .locator('.agent-item')
      .filter({ has: page.getByRole('tab', { name: 'Reviewer', exact: true }) })
    const reviewerTab = reviewerItem.getByRole('tab', { name: 'Reviewer', exact: true })
    const reviewerTrigger = reviewerItem.getByRole('button', {
      name: 'Agent actions for Reviewer',
      exact: true,
    })

    // Hover reveals trigger; clicking opens and toggles menu without switching active Agent
    await openRoster(page)
    await reviewerItem.hover()
    await expect(reviewerTrigger).toHaveCSS('opacity', '1')
    await reviewerTrigger.click()
    const menu = page.locator('.context-menu')
    await expect(menu).toBeVisible()
    await expect(reviewerTrigger).toHaveAttribute('aria-expanded', 'true')
    await expect(coordinatorTab).toHaveAttribute('aria-selected', 'true')
    await expect(composer).toHaveValue(coordinatorDraft)
    await expect(menu.getByRole('menuitem', { name: 'Configure Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Rename Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Duplicate Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Remove Agent', exact: true })).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath('01-agent-menu-dark.png'),
      animations: 'disabled',
    })
    await reviewerTrigger.click()
    await expect(menu).toBeHidden()
    await expect(reviewerTrigger).toHaveAttribute('aria-expanded', 'false')

    // Keyboard navigation and Escape focus restoration
    await reviewerTrigger.focus()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Configure Agent', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Rename Agent', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(reviewerTrigger).toBeFocused()

    // Coordinator menu omits Remove Agent
    await coordinatorTab.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Configure Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Rename Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Duplicate Agent', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Remove Agent', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()

    await openRoster(page)
    await reviewerTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Configure Agent' }).click()
    const sheet = page.getByRole('dialog', { name: 'Member details: Reviewer' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await openRoster(page)
    await expect(coordinatorTab).toHaveAttribute('aria-selected', 'true')
    await expect(composer).toHaveValue(coordinatorDraft)

    // Rename Agent inline on the tab via right-click menu (Escape cancels, Enter saves)
    await reviewerTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Rename Agent', exact: true }).click()
    await expect(page.locator('dialog:modal')).toHaveCount(0)
    const renameInput = team.getByRole('textbox', { name: 'Rename Reviewer', exact: true })
    await expect(renameInput).toBeVisible()
    await expect(renameInput).toBeFocused()
    await expect(renameInput).toHaveValue('Reviewer')
    await renameInput.fill('Discarded Name')
    await renameInput.press('Escape')
    await expect(renameInput).toHaveCount(0)
    await expect(reviewerTab).toBeVisible()
    await expect(reviewerTab).toBeFocused()

    await reviewerTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Rename Agent', exact: true }).click()
    await expect(renameInput).toBeVisible()
    await expect(renameInput).toBeFocused()
    await page.screenshot({
      path: testInfo.outputPath('02-rename-agent-inline-dark.png'),
      animations: 'disabled',
    })
    await renameInput.fill('Security Reviewer')
    await renameInput.press('Enter')
    const renamedTab = team.getByRole('tab', { name: 'Security Reviewer', exact: true })
    await expect(renamedTab).toBeVisible()
    await expect(renamedTab).toBeFocused()
    await expect(team.getByRole('tab', { name: 'Reviewer', exact: true })).toHaveCount(0)
    await expect(coordinatorTab).toHaveAttribute('aria-selected', 'true')
    await expect(composer).toHaveValue(coordinatorDraft)

    // Also verify inline rename appearance in light theme and commit-on-blur
    await setAppearance(page, 'light')
    await openRoster(page)
    await renamedTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Rename Agent', exact: true }).click()
    const lightRenameInput = team.getByRole('textbox', {
      name: 'Rename Security Reviewer',
      exact: true,
    })
    await expect(lightRenameInput).toBeFocused()
    await page.screenshot({
      path: testInfo.outputPath('02b-rename-agent-inline-light.png'),
      animations: 'disabled',
    })
    await lightRenameInput.fill('Sec Reviewer')
    await composer.click()
    await openRoster(page)
    const blurRenamedTab = team.getByRole('tab', { name: 'Sec Reviewer', exact: true })
    await expect(blurRenamedTab).toBeVisible()
    // Restore name to Security Reviewer before duplicate step
    await blurRenamedTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Rename Agent', exact: true }).click()
    const restoreInput = team.getByRole('textbox', { name: 'Rename Sec Reviewer', exact: true })
    await restoreInput.fill('Security Reviewer')
    await restoreInput.press('Enter')
    await expect(renamedTab).toBeVisible()

    // Duplicate Agent -> prefills CreateAgentDialog with copied settings
    await openRoster(page)
    await renamedTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Duplicate Agent', exact: true }).click()
    const duplicateDialog = page.getByRole('dialog', { name: 'Duplicate Agent', exact: true })
    await expect(duplicateDialog).toBeVisible()
    await expect(duplicateDialog.locator('input[name="name"]')).toHaveValue(
      'Security Reviewer copy',
    )
    await expect(duplicateDialog.locator('textarea[name="prompt"]')).toHaveValue(
      'Review diffs and verify edge cases.',
    )
    await page.screenshot({
      path: testInfo.outputPath('03-duplicate-agent-dialog-light.png'),
      animations: 'disabled',
    })
    await duplicateDialog.getByRole('button', { name: 'Create Agent', exact: true }).click()
    await openRoster(page)
    const copyTab = team.getByRole('tab', { name: 'Security Reviewer copy', exact: true })
    await expect(copyTab).toBeVisible()
    await expect(copyTab).toHaveAttribute('aria-selected', 'false')
    await expect(coordinatorTab).toHaveAttribute('aria-selected', 'true')

    // Removing a duplicate preserves the original recipient and draft.
    await copyTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Remove Agent', exact: true }).click()
    const removeDialog = page.getByRole('dialog', { name: 'Remove Agent', exact: true })
    await expect(removeDialog).toBeVisible()
    await expect(removeDialog).toContainText('Security Reviewer copy')
    await page.screenshot({
      path: testInfo.outputPath('04-remove-agent-modal-light.png'),
      animations: 'disabled',
    })
    await removeDialog.getByRole('button', { name: 'Remove', exact: true }).click()
    await openRoster(page)
    await expect(copyTab).toHaveCount(0)
    await expect(coordinatorTab).toHaveAttribute('aria-selected', 'true')
    await expect(composer).toHaveValue(coordinatorDraft)

    // Remove the last non-Coordinator Agent.
    await openRoster(page)
    await renamedTab.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Remove Agent', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Remove Agent', exact: true })
      .getByRole('button', { name: 'Remove', exact: true })
      .click()
    await openRoster(page)
    await expect(renamedTab).toHaveCount(0)
    await expect(team.getByRole('tab')).toHaveCount(1)
    await expect(page.locator('.composer-recipient')).toHaveCount(0)
    await page.screenshot({
      path: testInfo.outputPath('05-after-remove-single-agent-light.png'),
      animations: 'disabled',
    })

    // Active project run disables mutating Agent actions while keeping Configure Agent available
    const runningState = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
    runningState.agentRuns = [
      {
        projectId: runningState.activeProjectId!,
        discussionId: runningState.discussions[0]!.id,
        runId: 'active-run',
        memberId: 'coordinator',
        owner: 'user',
        phase: 'discussion',
        startedAt: Date.now(),
      },
    ]
    const runningFixture = await fixtureWindow(runningState)
    try {
      await openRoster(runningFixture)
      const runningTeam = runningFixture.getByRole('tablist', {
        name: 'Project Team',
        exact: true,
      })
      await runningTeam
        .getByRole('tab', { name: 'Reviewer', exact: true })
        .click({ button: 'right' })
      const runningMenu = runningFixture.locator('.context-menu')
      await expect(runningMenu).toBeVisible()
      await expect(
        runningMenu.getByRole('menuitem', { name: 'Configure Agent', exact: true }),
      ).toBeEnabled()
      for (const action of ['Rename Agent', 'Duplicate Agent', 'Remove Agent']) {
        const item = runningMenu.getByRole('menuitem', { name: action, exact: true })
        await expect(item).toBeDisabled()
        await expect(item).toHaveAttribute(
          'title',
          'Stop active project work before changing the Team.',
        )
      }
    } finally {
      await runningFixture.close()
    }
  } finally {
    await setAppearance(page, 'system')
    await page.evaluate(
      ({ projectId, team }) =>
        window.cohort.command({
          type: 'save-team',
          projectId,
          team,
          acknowledgePluginRisk: true,
        }),
      { projectId: base.activeProjectId!, team: originalTeam },
    )
  }
})

test('discussions can be deleted from context menus with session folder cleanup and styled Archived section', async ({}, testInfo) => {
  const paths = new StoragePaths(data)
  await setAppearance(page, 'dark')
  await newTopic('Delete active target')
  await newTopic('Delete archived target')

  const before = await page.evaluate(() => window.cohort.bootstrap())
  const projectId = before.activeProjectId!
  const activeTarget = before.discussions.find((item) => item.title === 'Delete active target')!
  const archivedTarget = before.discussions.find((item) => item.title === 'Delete archived target')!

  // Seed session attachments on disk for both discussions so we verify full folder deletion
  const activeDir = paths.discussion(projectId, activeTarget.id)
  const archivedDir = paths.discussion(projectId, archivedTarget.id)
  await mkdir(join(activeDir, 'attachments'), { recursive: true })
  await writeFile(join(activeDir, 'attachments', 'sample.txt'), 'active session file', 'utf8')
  await mkdir(join(archivedDir, 'attachments'), { recursive: true })
  await writeFile(join(archivedDir, 'attachments', 'sample.txt'), 'archived session file', 'utf8')

  // Archive one discussion so the Archived section is visible
  const discussionsNav = page.getByRole('navigation', {
    name: 'Project discussions',
    exact: true,
  })
  await discussionsNav
    .getByRole('button', { name: 'Delete archived target', exact: true })
    .click({ button: 'right' })
  const menu = page.locator('.context-menu')
  await expect(menu.getByRole('menuitem', { name: 'Rename discussion', exact: true })).toBeVisible()
  await expect(
    menu.getByRole('menuitem', { name: 'Archive discussion', exact: true }),
  ).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Delete discussion', exact: true })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('01-discussion-menu-delete-dark.png'),
    animations: 'disabled',
  })
  await menu.getByRole('menuitem', { name: 'Archive discussion', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click()

  // Expand the styled Archived section (dark + light)
  const archivedDetails = page.locator('.archived-discussions')
  await expect(archivedDetails).toBeVisible()
  await archivedDetails.locator('> summary').click()
  const archivedNav = page.getByRole('navigation', { name: 'Archived discussions', exact: true })
  const archivedRow = archivedNav.getByRole('button', {
    name: 'Delete archived target',
    exact: true,
  })
  await expect(archivedRow).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('02-archived-expanded-dark.png'),
    animations: 'disabled',
  })
  await setAppearance(page, 'light')
  await page.screenshot({
    path: testInfo.outputPath('03-archived-expanded-light.png'),
    animations: 'disabled',
  })

  // Delete archived discussion via right-click menu
  await archivedRow.click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Delete discussion', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Archive discussion', exact: true })).toHaveCount(
    0,
  )
  await menu.getByRole('menuitem', { name: 'Delete discussion', exact: true }).click()
  const deleteDialog = page.getByRole('dialog', { name: 'Delete discussion', exact: true })
  await expect(deleteDialog).toBeVisible()
  await expect(deleteDialog).toContainText('Delete archived target')
  await page.screenshot({
    path: testInfo.outputPath('04-delete-discussion-modal-light.png'),
    animations: 'disabled',
  })
  await deleteDialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(archivedRow).toHaveCount(0)
  await expect(stat(archivedDir)).rejects.toMatchObject({ code: 'ENOENT' })

  // Delete active discussion via right-click menu
  const activeRow = discussionsNav.getByRole('button', {
    name: 'Delete active target',
    exact: true,
  })
  await activeRow.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Delete discussion', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Delete discussion', exact: true })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()
  await expect(activeRow).toHaveCount(0)
  await expect(stat(activeDir)).rejects.toMatchObject({ code: 'ENOENT' })

  const stored = await new WorkspaceStore(data).load()
  expect(stored.discussions.some((item) => item.id === activeTarget.id)).toBe(false)
  expect(stored.discussions.some((item) => item.id === archivedTarget.id)).toBe(false)
  await setAppearance(page, 'system')
})
