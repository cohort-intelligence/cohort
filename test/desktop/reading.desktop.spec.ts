import { openRoster, chooseRecipient } from '../support/settings'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Message } from '../../src/shared/contracts'
import { READ_RECEIPTS_STORAGE_KEY } from '../../src/renderer/conversation/unread-updates'
import { colorChannels, contrastRatio } from '../support/color-contrast'
import { isDesktopHeadless } from '../support/desktop'
import { openSettings, setAppearance } from '../support/settings'
import { selectRecentProject } from '../support/project-navigation'
import { openWorkspaceTool } from '../support/workbench'
import {
  application,
  page,
  interactionState,
  fixtureWindow,
  waitForMinimumViewport,
  readingHistory,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('external conversation links are recognizable before hover and keep their destinations', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Review the setup guide'
  const prTitle = 'PR #42: Update the setup guide'
  const prUrl = 'https://github.com/example-org/example-repo/pull/42'
  const guideUrl =
    'https://example.com/guides/configure-a-shared-development-workspace?section=review-and-merge-your-first-pull-request'
  const mention = 'The shorthand PR#42 by itself is not a link.'
  topic.messages = [
    {
      id: 'links-prompt',
      role: 'user',
      memberId: null,
      recipientId: topic.memberId,
      inputSource: 'user',
      content: 'Which PR changed the setup guide, and where can I read the guide?',
      status: 'complete',
      createdAt: 1,
    },
    {
      id: 'links-reply',
      role: 'assistant',
      memberId: topic.memberId,
      content: `The change is in [${prTitle}](${prUrl}).\n\n${guideUrl}\n\n${mention}`,
      status: 'complete',
      createdAt: 2,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const reply = fixture.locator('[data-timeline-id="links-reply"] .markdown')
    const labeled = reply.getByRole('button', { name: prTitle, exact: true })
    const bare = reply.getByRole('button', { name: guideUrl, exact: true })
    await expect(reply.getByText(mention, { exact: true })).toBeVisible()
    await expect(reply.getByRole('button')).toHaveCount(2)
    await expect(reply.locator('svg')).toHaveCount(0)

    await fixture.emulateMedia({ forcedColors: 'none' })
    for (const [theme, width, height, image] of [
      ['light', 1160, 680, '01-conversation-links-light.png'],
      ['dark', 900, 620, '02-conversation-links-dark-narrow.png'],
    ] as const) {
      await fixture.setViewportSize({ width, height })
      await setAppearance(fixture, theme)
      await expect(fixture.locator('html')).toHaveAttribute('data-theme', theme)
      await fixture.mouse.move(10, 10)
      const { link, text, surface } = await bare.evaluate((button) => ({
        link: getComputedStyle(button).color,
        text: getComputedStyle(button.closest('.markdown')!).color,
        surface: getComputedStyle(button.closest('.workspace')!).backgroundColor,
      }))
      expect(link).not.toBe(text)
      expect(contrastRatio(colorChannels(link), colorChannels(surface))).toBeGreaterThanOrEqual(4.5)
      await expect(labeled).toHaveCSS('color', link)
      for (const control of [labeled, bare]) {
        await expect(control).toHaveCSS('text-decoration-line', 'underline')
      }
      expect(await reply.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        await reply.evaluate((element) => element.clientWidth),
      )
      await fixture.screenshot({ path: testInfo.outputPath(image), animations: 'disabled' })
    }

    await labeled.click()
    await bare.press('Enter')
    await expect(bare).toBeFocused()
    await expect
      .poll(() =>
        fixture.evaluate(() =>
          Reflect.get(window.cohort, 'commands')().filter(
            (command: { type: string }) => command.type === 'open-url',
          ),
        ),
      )
      .toEqual([
        { type: 'open-url', url: prUrl },
        { type: 'open-url', url: guideUrl },
      ])
  } finally {
    await fixture.close()
  }
})

test('work folds at the next reply and stays open after a manual review', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Review the setup guide'
  const runId = 'setup-run'
  const memberId = topic.memberId
  const reasoning: Message = {
    id: 'summary',
    runId,
    memberId,
    role: 'assistant',
    kind: 'reasoning',
    content: 'Checking whether both setup sections install the same dependencies.',
    createdAt: 2000,
    status: 'streaming',
  }
  const reply: Message = {
    id: 'answer',
    runId,
    memberId,
    role: 'assistant',
    content: '',
    createdAt: 6000,
    status: 'streaming',
  }
  topic.messages = [
    {
      ...reply,
      id: 'intro',
      content: 'I’ll compare the two setup sections.',
      createdAt: 1000,
      status: 'complete',
    },
    reasoning,
  ]
  state.activities = [
    {
      id: 'read',
      memberId,
      runId,
      projectId: topic.projectId,
      discussionId: topic.id,
      kind: 'tool',
      label: 'read_file',
      toolArguments: '{"path":"README.md"}',
      detail: 'Read setup guide',
      status: 'complete',
      createdAt: 3000,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const update = () =>
      fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    const capture = (name: string) =>
      fixture.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })
    await setAppearance(fixture, 'dark')
    state.settings = (await fixture.evaluate(() => window.cohort.bootstrap())).settings
    const group = fixture.locator('.work-group')
    const summary = group.locator(':scope > summary')
    const tool = group.locator('[data-timeline-id="read"] > summary')
    await expect(fixture.getByText(reasoning.content)).toBeVisible()
    await expect(tool).toBeVisible()
    await capture('01-live-dark')
    reasoning.status = 'complete'
    topic.messages.push(reply)
    await update()
    await expect(tool).toBeVisible()
    await tool.focus()
    reply.content = 'Both sections install the same packages.'
    await update()
    await expect(summary).toHaveText('1 reasoning summary · 1 tool call · 4s')
    await expect(summary).toBeFocused()
    await expect(tool).toBeHidden()
    await expect(fixture.getByText(reply.content)).toBeVisible()
    await capture('02-folded-dark')
    await summary.press('Enter')
    await group.locator('.reasoning > summary').click()
    reply.content += ' Keep just the first command.'
    await update()
    await expect(fixture.getByText(reply.content)).toBeVisible()
    await expect(fixture.getByText(reasoning.content)).toBeVisible()
    await expect(tool).toBeVisible()
    await capture('03-reviewed-dark')
    await fixture.setViewportSize({ width: 900, height: 620 })
    await setAppearance(fixture, 'light')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await summary.click()
    await expect(tool).toBeHidden()
    await expect(summary).toBeInViewport()
    await capture('04-folded-light')
  } finally {
    await fixture.close()
  }
})

test('reasoning folds into a compact row and consecutive replies keep one nameplate', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Simplify the setup guide'
  const reasoning: Message = {
    id: 'live-reasoning',
    role: 'assistant',
    memberId: topic.memberId,
    kind: 'reasoning',
    content:
      'Both setup sections install the same dependencies. I will check [the setup notes](https://example.invalid/setup) before recommending what to merge.',
    status: 'streaming',
    createdAt: 4,
  }
  const reply: Message = {
    id: 'continuation',
    role: 'assistant',
    memberId: topic.memberId,
    content:
      'Merge the two install instructions into one command. Keep the optional setup separate.',
    status: 'streaming',
    createdAt: 5,
  }
  const prompt: Message = {
    id: 'setup-prompt',
    role: 'user',
    memberId: null,
    recipientId: topic.memberId,
    inputSource: 'user',
    content: 'Which steps can we simplify in the setup guide?',
    status: 'complete',
    createdAt: 1,
  }
  topic.messages = [
    prompt,
    {
      ...reply,
      id: 'first-reply',
      content: 'I will compare the quick start with the full setup instructions.',
      status: 'complete',
      createdAt: 2,
    },
    reasoning,
  ]
  state.activities = [
    {
      id: 'read-setup',
      projectId: topic.projectId,
      discussionId: topic.id,
      memberId: topic.memberId,
      runId: null,
      label: 'Read setup guide',
      detail: 'Compared both sets of instructions.',
      status: 'complete',
      createdAt: 3,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'dark')
    state.settings = (await fixture.evaluate(() => window.cohort.bootstrap())).settings
    const update = () =>
      fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    const capture = (name: string) =>
      fixture.screenshot({ path: test.info().outputPath(`${name}.png`) })
    const section = fixture.locator('[data-timeline-id="live-reasoning"]')
    const summary = section.locator('summary')
    const notes = section.getByRole('button', { name: 'the setup notes', exact: true })
    const firstReply = fixture.locator('[data-timeline-id="first-reply"]')
    const continuation = fixture.locator('[data-timeline-id="continuation"]')
    await expect(section).toHaveAttribute('open')
    await expect(notes).toBeVisible()
    await expect(firstReply.locator('.message-meta strong')).toHaveText('Coordinator')
    const expanded = (await section.boundingBox())!
    await capture('01-streaming-reasoning-dark')
    await notes.focus()
    await expect(notes).toBeFocused()
    reasoning.status = 'complete'
    topic.messages.push(reply)
    await update()
    await expect(section).not.toHaveAttribute('open')
    await expect(notes).toBeHidden()
    await expect(summary).toBeFocused()
    await expect(continuation.getByText(reply.content)).toBeVisible()
    await expect(continuation.locator('.avatar')).toHaveCount(0)
    await expect(continuation.locator('.message-status')).toHaveText('streaming')
    const collapsed = (await section.boundingBox())!
    expect(collapsed.width).toBeLessThan(expanded.width / 2)
    expect(collapsed.height).toBeLessThan(expanded.height)
    await capture('02-auto-folded-reply-dark')

    await summary.press('Enter')
    await expect(notes).toBeVisible()
    reply.status = 'complete'
    topic.messages.push({
      ...prompt,
      id: 'follow-up',
      content: 'Can you show the shorter version?',
      createdAt: 6,
    })
    await update()
    await expect(fixture.locator('[data-timeline-id="follow-up"]')).toHaveAttribute(
      'aria-label',
      'You',
    )
    await expect(fixture.locator('[data-timeline-id="follow-up"] .message-meta')).toHaveCount(0)
    await expect(continuation.locator('.message-meta')).toHaveCount(0)
    await expect(section).toHaveAttribute('open')
    await capture('03-reopened-and-speaker-change-dark')

    await setAppearance(fixture, 'light')
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await nativeWindow.dispose()
    await waitForMinimumViewport(fixture)
    await expect(section).toHaveAttribute('open')
    await summary.press('Enter')
    await expect(section).not.toHaveAttribute('open')
    await firstReply.evaluate((element) => element.scrollIntoView({ block: 'start' }))
    await fixture.locator('.conversation-scroll').evaluate((element) => element.scrollBy(0, -12))
    await expect(firstReply).toBeInViewport({ ratio: 1 })
    await expect(summary).toBeInViewport({ ratio: 1 })
    await expect(continuation).toBeInViewport({ ratio: 1 })
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await capture('04-compact-layout-narrow-light')

    await continuation.click({ button: 'right' })
    await expect(continuation.locator('.timeline-time')).toBeVisible()
    await expect(continuation.locator('.avatar')).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('scroll bursts coalesce view writes and pagehide flushes the latest position for reload', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.discussions[0]!.messages = readingHistory('coordinator')
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Draft survives batched scroll storage')
    await fixture.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    const area = fixture.locator('.conversation-scroll')
    const immediate = await area.evaluate((element) => {
      const writes: string[] = []
      Reflect.set(window, 'cohortScrollWrites', writes)
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'cohort:ui:v2') writes.push(value)
        original.call(this, key, value)
      }
      for (let index = 0; index < 100; index++) {
        element.scrollTop = 100 + index
        element.dispatchEvent(new Event('scroll'))
      }
      return writes.length
    })
    expect(immediate).toBe(0)
    await expect
      .poll(() => fixture.evaluate(() => Reflect.get(window, 'cohortScrollWrites').length))
      .toBe(1)
    const flushed = await area.evaluate((element) => {
      for (let index = 0; index < 100; index++) {
        element.scrollTop = 350 + index
        element.dispatchEvent(new Event('scroll'))
      }
      window.dispatchEvent(new Event('pagehide'))
      return {
        count: Reflect.get(window, 'cohortScrollWrites').length,
        position: element.scrollTop,
      }
    })
    expect(flushed.count).toBe(2)
    await fixture.reload()
    await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(flushed.position)
    await expect(composer).toHaveValue('Draft survives batched scroll storage')
  } finally {
    await fixture.close()
  }
})

test('new results follow the bottom but preserve earlier reading and count streaming entries once', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.messages = readingHistory('coordinator')
  const fixture = await fixtureWindow(state)
  try {
    const nativeWindow = await application.browserWindow(fixture)
    await expect
      .poll(() => nativeWindow.evaluate((window) => window.isVisible()))
      .toBe(!isDesktopHeadless())
    await fixture
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Keep this unsent draft')
    await expect.poll(() => fixture.evaluate(() => document.hasFocus())).toBe(true)
    const area = fixture.locator('.conversation-scroll')
    const gap = () =>
      area.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)
    await expect.poll(gap).toBeLessThanOrEqual(32)
    topic.messages.push({
      id: 'reading-long-result',
      role: 'assistant',
      memberId: 'coordinator',
      content: Array.from(
        { length: 26 },
        (_, index) => `Result ${index}. ${'A detailed new result. '.repeat(35)}`,
      ).join('\n\n'),
      status: 'complete',
      createdAt: Date.now(),
    })
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('[data-timeline-id="reading-long-result"]')).toBeVisible()
    await expect.poll(gap).toBeLessThanOrEqual(32)
    await expect(fixture.getByRole('button', { name: 'Jump to latest', exact: true })).toHaveCount(
      0,
    )
    const historyHeight = await area.evaluate((element) => element.clientHeight)
    const composerBounds = await fixture.locator('.composer-wrap').boundingBox()
    const reasoning = fixture.locator('[data-timeline-id="reading-history-0"]')
    await expect(reasoning).not.toHaveAttribute('open')
    await reasoning.locator('summary').click()
    await expect(reasoning).toHaveAttribute('open')
    await area.evaluate((element) => {
      element.scrollTop = 80
    })
    await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(80)
    await expect(fixture.locator('.conversation-updates')).toContainText('Reading earlier messages')
    await expect(fixture.locator('.conversation-updates')).toHaveCSS('position', 'absolute')
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveClass('sr-only')
    const jumpBounds = await fixture
      .getByRole('button', { name: 'Jump to latest', exact: true })
      .boundingBox()
    expect(jumpBounds!.width).toBeLessThanOrEqual(36)
    expect(jumpBounds!.height).toBeLessThanOrEqual(36)
    expect(await area.evaluate((element) => element.clientHeight)).toBe(historyHeight)
    expect(await fixture.locator('.composer-wrap').boundingBox()).toEqual(composerBounds)
    topic.messages.push(
      {
        id: 'reading-stream',
        role: 'assistant',
        memberId: 'coordinator',
        content: 'Partial A',
        status: 'streaming',
        createdAt: Date.now() + 1,
      },
      {
        id: 'reading-own-input',
        role: 'user',
        memberId: null,
        recipientId: 'coordinator',
        inputSource: 'user',
        content: 'My own input is not an unread result.',
        status: 'complete',
        createdAt: Date.now() + 2,
      },
    )
    state.activities.push({
      id: 'reading-tool',
      projectId: topic.projectId,
      discussionId: topic.id,
      memberId: 'coordinator',
      runId: null,
      label: 'Reading source',
      detail: 'Tool started',
      status: 'running',
      createdAt: Date.now() + 3,
    })
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
      '2 new updates',
    )
    await expect(fixture.locator('.conversation-update-count')).toHaveText('2')
    expect(await area.evaluate((element) => element.clientHeight)).toBe(historyHeight)
    expect(await fixture.locator('.composer-wrap').boundingBox()).toEqual(composerBounds)
    await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(80)
    for (const content of ['Partial B', 'More streamed output', 'Final streamed answer']) {
      topic.messages.find((item) => item.id === 'reading-stream')!.content = content
      state.activities[0]!.detail = content
      await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
      await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
        '2 new updates',
      )
    }
    topic.messages.find((item) => item.id === 'reading-stream')!.status = 'complete'
    state.activities[0]!.status = 'complete'
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
      '2 new updates',
    )
    await expect(reasoning).toHaveAttribute('open')
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
      'Keep this unsent draft',
    )
    for (const theme of ['light', 'dark']) {
      await setAppearance(fixture, theme)
      await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(80)
      await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
        '2 new updates',
      )
    }
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await nativeWindow.dispose()
    await waitForMinimumViewport(fixture)
    for (const selector of [
      '.conversation-updates button',
      '.composer-wrap textarea',
      '.send-button',
    ]) {
      const bounds = await fixture.locator(selector).evaluate((element) => {
        const box = element.getBoundingClientRect()
        return {
          positive: box.width > 0 && box.height > 0,
          fits: box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        }
      })
      expect(bounds).toEqual({ positive: true, fits: true })
    }
    await test.info().attach('new-results-minimum-window', {
      body: await fixture.screenshot({
        path: test.info().outputPath('new-results-minimum-window.png'),
      }),
      contentType: 'image/png',
    })
    const jump = fixture.getByRole('button', { name: 'Jump to latest', exact: true })
    await jump.focus()
    await jump.press('Enter')
    await expect.poll(gap).toBeLessThanOrEqual(32)
    await expect(fixture.locator('.conversation-updates')).toHaveCount(0)
    await expect(
      fixture.getByRole('tab', { name: 'Coordinator', exact: true }).locator('.unread-badge'),
    ).toHaveCount(0)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
      { type: 'save-appearance', appearance: 'light' },
      { type: 'save-appearance', appearance: 'dark' },
    ])
  } finally {
    await fixture.close()
  }
})

test('unread results combine direct replies but stay isolated across topics, projects and hidden evidence', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.messages = readingHistory('coordinator')
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const coordinator = fixture.getByRole('tab', { name: 'Coordinator', exact: true })
    const reviewer = fixture.getByRole('tab', { name: 'Reviewer', exact: true })
    const area = fixture.locator('.conversation-scroll')
    await area.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(fixture.locator('.conversation-updates')).toBeVisible()
    await chooseRecipient(fixture, 'Reviewer')
    topic.messages.push(
      {
        id: 'unread-reviewer',
        role: 'assistant',
        memberId: 'reviewer',
        content: 'A visible Reviewer response',
        status: 'complete',
        createdAt: Date.now(),
      },
      {
        id: 'unread-coordinator',
        role: 'assistant',
        memberId: 'coordinator',
        content: 'Coordinator response while you read another Agent',
        status: 'complete',
        createdAt: Date.now() + 1,
      },
    )
    state.discussions[1]!.messages.push({
      id: 'unread-other-topic',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'A result in another topic',
      status: 'complete',
      createdAt: Date.now() + 2,
    })
    state.discussions[2]!.messages[0]!.content = 'Updated Reviewer result in another project'
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await openRoster(fixture)
    await expect(coordinator).toHaveAccessibleDescription('1 unread updates')
    await expect(reviewer).toHaveAccessibleDescription('1 unread updates')
    const otherTopic = fixture
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: 'Running UX topic', exact: true })
    await expect(otherTopic).toHaveAccessibleDescription('Unread updates')
    await chooseRecipient(fixture, 'Coordinator')
    await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(0)
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
      '2 new updates',
    )
    const settings = await openSettings(fixture)
    topic.messages.push({
      id: 'unread-hidden-panel',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'Output received while settings were open',
      status: 'complete',
      createdAt: Date.now() + 3,
    })
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await openRoster(fixture)
    await expect(coordinator).toHaveAccessibleDescription('2 unread updates')
    await fixture.keyboard.press('Escape')
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
      '3 new updates',
    )
    await fixture.getByRole('button', { name: 'Jump to latest', exact: true }).click()
    await openRoster(fixture)
    await expect(coordinator.locator('.unread-badge')).toHaveCount(0)
    await fixture.keyboard.press('Escape')
    await openWorkspaceTool(fixture, 'Files')
    await fixture.getByRole('button', { name: 'Expand workspace tool', exact: true }).click()
    await expect(area).toBeHidden()
    topic.messages.push({
      id: 'unread-expanded-evidence',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'Output behind full-width evidence',
      status: 'complete',
      createdAt: Date.now() + 4,
    })
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('.discussion-row.active .unread-dot')).toBeVisible()
    await fixture.getByRole('button', { name: 'Close Files tab', exact: true }).click()
    await expect(fixture.locator('.conversation-updates [role="status"]')).toHaveText(
      '1 new update',
    )
    await fixture.getByRole('button', { name: 'Jump to latest', exact: true }).click()
    await openRoster(fixture)
    await expect(coordinator.locator('.unread-badge')).toHaveCount(0)
    await fixture.keyboard.press('Escape')
    await fixture.reload()
    await expect(fixture.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await expect(otherTopic).toHaveAccessibleDescription('Unread updates')
    await selectRecentProject(fixture, 'interaction-other')
    await expect(fixture.locator('.conversation')).toContainText(
      'Updated Reviewer result in another project',
    )
    await expect(reviewer.locator('.unread-badge')).toHaveCount(0)
    await selectRecentProject(fixture, topic.projectId)
    await expect(otherTopic).toHaveAccessibleDescription('Unread updates')
    await otherTopic.click()
    await expect(otherTopic.locator('.unread-dot')).toHaveCount(0)
    expect(
      (await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).every(
        (command: { type: string }) => command.type === 'open-recent-workspace',
      ),
    ).toBe(true)
  } finally {
    await fixture.close()
  }
})

test('discussion unread dots clear on opening independently of Agent counts and scroll position', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[1]!
  topic.messages = readingHistory('coordinator')
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  try {
    const navigation = fixture.getByRole('navigation', { name: 'Project discussions' })
    const currentTopic = navigation.getByRole('button', { name: 'Current UX topic', exact: true })
    const targetTopic = navigation.getByRole('button', { name: topic.title, exact: true })
    const coordinator = fixture.getByRole('tab', { name: 'Coordinator', exact: true })
    const reviewer = fixture.getByRole('tab', { name: 'Reviewer', exact: true })
    const area = fixture.locator('.conversation-scroll')
    await targetTopic.click()
    await area.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(fixture.getByRole('button', { name: 'Jump to latest', exact: true })).toBeVisible()
    await currentTopic.click()
    topic.messages.push(
      {
        id: 'discussion-dot-coordinator',
        role: 'assistant',
        memberId: 'coordinator',
        content: 'New Coordinator response',
        status: 'complete',
        createdAt: Date.now(),
      },
      {
        id: 'discussion-dot-reviewer',
        role: 'assistant',
        memberId: 'reviewer',
        content: 'New Reviewer response',
        status: 'complete',
        createdAt: Date.now() + 1,
      },
    )
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(targetTopic.locator('.unread-dot')).toBeVisible()
    await expect(targetTopic).toHaveAccessibleDescription('Unread updates')
    await expect(targetTopic.locator('.truncate')).toHaveText(topic.title)
    await expect(targetTopic.locator('.unread-badge')).toHaveCount(0)

    await targetTopic.click()
    await expect(targetTopic.locator('.unread-dot')).toHaveCount(0)
    await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBe(0)
    await openRoster(fixture)
    await expect(coordinator).toHaveAccessibleDescription('1 unread updates')
    await expect(reviewer).toHaveAccessibleDescription('1 unread updates')
    await fixture.keyboard.press('Escape')
    await currentTopic.click()
    await expect(targetTopic.locator('.unread-dot')).toHaveCount(0)
    await fixture.reload()
    await expect(currentTopic).toHaveAttribute('aria-current', 'page')
    await expect(targetTopic.locator('.unread-dot')).toHaveCount(0)

    topic.messages.at(-1)!.content = 'A subsequent Reviewer update'
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(targetTopic.locator('.unread-dot')).toBeVisible()
    await targetTopic.click()
    await expect(targetTopic.locator('.unread-dot')).toHaveCount(0)
    await openRoster(fixture)
    await expect(reviewer).toHaveAccessibleDescription('1 unread updates')
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  } finally {
    await fixture.close()
  }
})

test('unread storage failures are explicit and do not remove conversation history', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.discussions[0]!.messages = readingHistory('coordinator')
  const fixture = await fixtureWindow(state)
  try {
    await expect
      .poll(() => fixture.evaluate((key) => localStorage.getItem(key), READ_RECEIPTS_STORAGE_KEY))
      .not.toBeNull()
    await fixture.evaluate(
      (key) => localStorage.setItem(key, 'not valid JSON'),
      READ_RECEIPTS_STORAGE_KEY,
    )
    await fixture.reload()
    await expect(fixture.locator('.error-banner')).toContainText(
      'Unread status could not be restored',
    )
    await expect(fixture.locator('[data-timeline-id="reading-history-29"]')).toBeVisible()
    await fixture.getByRole('button', { name: 'Dismiss error', exact: true }).click()
    await fixture.evaluate((key) => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new Error('Unread fixture storage is full')
        original.call(this, name, value)
      }
    }, READ_RECEIPTS_STORAGE_KEY)
    state.discussions[0]!.messages.push({
      id: 'unread-storage-result',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'History remains available even when read status cannot persist',
      status: 'complete',
      createdAt: Date.now(),
    })
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('.error-banner')).toContainText(
      'Unread status could not be saved: Unread fixture storage is full',
    )
    await expect(fixture.locator('.conversation')).toContainText(
      'History remains available even when read status cannot persist',
    )
  } finally {
    await fixture.close()
  }
})

test('scroll container stops at the composer top edge, fades conditionally above it, and keeps slash menu floating', async () => {
  const captureDir = process.env.COHORT_REVIEW_SCREENSHOTS_DIR
  const capture = async (target: typeof page, name: string) => {
    if (!captureDir) return
    await mkdir(captureDir, { recursive: true })
    await target.screenshot({ path: join(captureDir, `${name}.png`) })
  }

  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Long conversation scroll boundary'
  topic.messages = readingHistory('coordinator')

  const fixture = await fixtureWindow(state)
  try {
    const media = await fixture.context().newCDPSession(fixture)
    const setSystemReducedTransparency = (enabled: boolean) =>
      media.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-reduced-transparency', value: enabled ? 'reduce' : 'no-preference' },
          { name: 'prefers-contrast', value: 'no-preference' },
          { name: 'forced-colors', value: 'none' },
        ],
      })
    // The hosted macOS runner enables reduced transparency by default.
    await setSystemReducedTransparency(false)
    const area = fixture.locator('.conversation-scroll')
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const readLayout = () =>
      fixture.evaluate(() => {
        const scroll = document.querySelector('.conversation-scroll')!
        const dock = document.querySelector('.conversation-dock')!
        const box = document.querySelector('.composer')!
        const scrollRect = scroll.getBoundingClientRect()
        const dockRect = dock.getBoundingClientRect()
        const boxRect = box.getBoundingClientRect()
        const topFade = parseFloat(getComputedStyle(scroll, '::before').opacity)
        const bottomFade = parseFloat(getComputedStyle(scroll, '::after').opacity)
        return {
          scrollBottom: Math.round(scrollRect.bottom),
          scrollHeight: Math.round(scrollRect.height),
          dockTop: Math.round(dockRect.top),
          composerTop: Math.round(boxRect.top),
          topFade,
          bottomFade,
          overflows: scroll.scrollHeight > scroll.clientHeight,
        }
      })

    // 1. Light theme at latest: scrollbar ends at composer top edge; top fade visible, bottom fade hidden.
    await setAppearance(fixture, 'light')
    await expect
      .poll(async () => {
        const m = await readLayout()
        return {
          aligned: m.scrollBottom <= m.composerTop + 1 && Math.abs(m.scrollBottom - m.dockTop) <= 1,
          topFade: m.topFade,
          bottomFade: m.bottomFade,
          overflows: m.overflows,
        }
      })
      .toEqual({ aligned: true, topFade: 1, bottomFade: 0, overflows: true })
    await capture(fixture, '01-bottom-light')

    // 2. Scrolled into middle of long conversation: bottom fade appears right above composer; top fade stays visible.
    const middleScrollTop = await area.evaluate((el) => {
      const target = Math.floor((el.scrollHeight - el.clientHeight) / 2)
      el.scrollTop = target
      return target
    })
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(middleScrollTop)
    await expect
      .poll(async () => {
        const m = await readLayout()
        return { topFade: m.topFade, bottomFade: m.bottomFade }
      })
      .toEqual({ topFade: 1, bottomFade: 1 })
    await capture(fixture, '02-scrolled-middle-light')

    // 3. Scrolled to very top: top fade hides, bottom fade remains visible.
    await area.evaluate((el) => {
      el.scrollTop = 0
    })
    await expect
      .poll(async () => {
        const m = await readLayout()
        return { topFade: m.topFade, bottomFade: m.bottomFade }
      })
      .toEqual({ topFade: 0, bottomFade: 1 })

    // 4. Opening slash menu floats above the composer with frosted glass without shrinking the scroll container.
    const beforeSlash = await readLayout()
    await composer.fill('/')
    const slashMenu = fixture.locator('.slash-menu')
    await expect(slashMenu).toBeVisible()
    const slashMetrics = await fixture.evaluate(() => {
      const menu = document.querySelector('.slash-menu')!
      const box = document.querySelector('.composer')!
      const scroll = document.querySelector('.conversation-scroll')!
      const menuRect = menu.getBoundingClientRect()
      const boxRect = box.getBoundingClientRect()
      const scrollRect = scroll.getBoundingClientRect()
      const menuStyle = getComputedStyle(menu)
      const boxStyle = getComputedStyle(box)
      return {
        scrollHeight: Math.round(scrollRect.height),
        scrollBottom: Math.round(scrollRect.bottom),
        menuBottom: Math.round(menuRect.bottom),
        composerTop: Math.round(boxRect.top),
        alignedInline:
          Math.abs(Math.round(menuRect.left - boxRect.left)) <= 1 &&
          Math.abs(Math.round(menuRect.right - boxRect.right)) <= 1,
        menuBlur: menuStyle.backdropFilter,
        menuBg: menuStyle.backgroundColor,
        menuImage: menuStyle.backgroundImage,
        composerBlur: boxStyle.backdropFilter,
        composerBg: boxStyle.backgroundColor,
        composerImage: boxStyle.backgroundImage,
      }
    })
    expect(slashMetrics.scrollHeight).toBe(beforeSlash.scrollHeight)
    expect(slashMetrics.scrollBottom).toBe(beforeSlash.scrollBottom)
    expect(slashMetrics.menuBottom).toBeLessThan(slashMetrics.composerTop)
    expect(slashMetrics.alignedInline).toBe(true)
    expect(slashMetrics.menuBlur).toBe('blur(16px) saturate(1.4)')
    expect(slashMetrics.composerBlur).toBe('blur(16px) saturate(1.4)')
    expect(slashMetrics.menuBg).toContain('rgba(')
    expect(slashMetrics.composerBg).toContain('rgba(')
    expect(slashMetrics.menuImage).toBe('none')
    expect(slashMetrics.composerImage).toBe('none')
    await capture(fixture, '03-slash-menu-floating-light')
    await composer.press('Escape')
    await composer.fill('')

    // 4b. HITL approval card uses gradient-free frosted glass and keeps the scroll container above the dock.
    state.approvals = [
      {
        id: 'glass-hitl-question',
        projectId: topic.projectId,
        discussionId: topic.id,
        runId: null,
        memberId: topic.memberId,
        kind: 'question',
        title: 'Choose rollout strategy for conversation updates',
        detail: '',
        choices: [
          'Enable frosted glass floating surfaces across chatbox, HITL, and slash menu',
          'Keep compact opaque surfaces only',
        ],
        allowFreeform: true,
      },
    ]
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    const approvalCard = fixture.locator('.approval-card')
    await expect(approvalCard).toBeVisible()
    const hitlGlass = await fixture.evaluate(() => {
      const card = document.querySelector('.approval-card')!
      const scroll = document.querySelector('.conversation-scroll')!.getBoundingClientRect()
      const dock = document.querySelector('.conversation-dock')!.getBoundingClientRect()
      const style = getComputedStyle(card)
      return {
        blur: style.backdropFilter,
        bg: style.backgroundColor,
        image: style.backgroundImage,
        scrollBottom: Math.round(scroll.bottom),
        dockTop: Math.round(dock.top),
      }
    })
    expect(hitlGlass.blur).toBe('blur(16px) saturate(1.4)')
    expect(hitlGlass.bg).toContain('rgba(')
    expect(hitlGlass.image).toBe('none')
    expect(Math.abs(hitlGlass.scrollBottom - hitlGlass.dockTop)).toBeLessThanOrEqual(1)
    await capture(fixture, '03b-hitl-glass-light')

    // 4c. Settings transparency slider adjusts floating surface alpha live and persists.
    const settings = await openSettings(fixture)
    const slider = settings.getByRole('slider', { name: 'Transparency', exact: true })
    await expect(slider).toHaveValue('25')
    await slider.fill('45')
    await expect(slider).toHaveValue('45')
    await expect(settings.locator('.settings-transparency-value')).toHaveText('45%')
    await expect
      .poll(
        async () =>
          (await fixture.evaluate(() => window.cohort.bootstrap())).settings?.global
            .surfaceTransparency,
      )
      .toBe(45)
    await capture(fixture, '03c-settings-transparency-light')
    await expect
      .poll(() =>
        fixture.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue('--surface-transparency')
            .trim(),
        ),
      )
      .toBe('45%')
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await composer.fill('/')
    await expect(slashMenu).toBeVisible()
    const moreTransparentBg = await slashMenu.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(moreTransparentBg).not.toBe(slashMetrics.menuBg)
    await capture(fixture, '03d-slash-menu-45pct-light')
    await setSystemReducedTransparency(true)
    for (const surface of [slashMenu, fixture.locator('.composer'), approvalCard]) {
      await expect(surface).toHaveCSS('backdrop-filter', 'none')
      const background = await surface.evaluate((el) => getComputedStyle(el).backgroundColor)
      expect(colorChannels(background)[3] ?? 1).toBe(1)
    }
    await setSystemReducedTransparency(false)
    await expect(slashMenu).toHaveCSS('backdrop-filter', slashMetrics.menuBlur)
    await expect(slashMenu).toHaveCSS('background-color', moreTransparentBg)
    await composer.press('Escape')
    await composer.fill('')

    // Reset transparency back to default 25% for dark theme checks.
    const settingsReset = await openSettings(fixture)
    await settingsReset.getByRole('slider', { name: 'Transparency', exact: true }).fill('25')
    await expect(settingsReset.locator('.settings-transparency-value')).toHaveText('25%')
    await expect
      .poll(
        async () =>
          (await fixture.evaluate(() => window.cohort.bootstrap())).settings?.global
            .surfaceTransparency,
      )
      .toBe(25)
    await settingsReset.getByRole('button', { name: 'Back to workspace', exact: true }).click()

    // 5. Dark theme HITL, slash menu, scrolled middle & bottom captures.
    await setAppearance(fixture, 'dark')
    state.settings = (await fixture.evaluate(() => window.cohort.bootstrap())).settings
    await expect(approvalCard).toBeVisible()
    await capture(fixture, '04a-hitl-glass-dark')

    state.approvals = []
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(approvalCard).toHaveCount(0)
    await fixture.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    const darkMiddle = await area.evaluate((el) => {
      const target = Math.floor((el.scrollHeight - el.clientHeight) / 2)
      el.scrollTop = target
      return target
    })
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(darkMiddle)
    await expect
      .poll(async () => {
        const m = await readLayout()
        return {
          aligned: m.scrollBottom <= m.composerTop + 1,
          topFade: m.topFade,
          bottomFade: m.bottomFade,
        }
      })
      .toEqual({ aligned: true, topFade: 1, bottomFade: 1 })
    await capture(fixture, '04-scrolled-middle-dark')

    await composer.fill('/')
    await expect(slashMenu).toBeVisible()
    await capture(fixture, '04b-slash-menu-floating-dark')
    await composer.press('Escape')
    await composer.fill('')

    await fixture.getByRole('button', { name: 'Jump to latest', exact: true }).click()
    await expect
      .poll(async () => {
        const m = await readLayout()
        return { topFade: m.topFade, bottomFade: m.bottomFade }
      })
      .toEqual({ topFade: 1, bottomFade: 0 })
    await capture(fixture, '05-bottom-dark')

    // 6. Narrow window (900x620) preserves alignment and inline-aligned floating slash menu.
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await nativeWindow.dispose()
    await waitForMinimumViewport(fixture)
    await fixture.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    const narrowMiddle = await area.evaluate((el) => {
      const target = Math.floor((el.scrollHeight - el.clientHeight) / 2)
      el.scrollTop = target
      return target
    })
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(narrowMiddle)
    await expect
      .poll(async () => {
        const m = await readLayout()
        return {
          aligned: m.scrollBottom <= m.composerTop + 1 && Math.abs(m.scrollBottom - m.dockTop) <= 1,
          topFade: m.topFade,
          bottomFade: m.bottomFade,
        }
      })
      .toEqual({ aligned: true, topFade: 1, bottomFade: 1 })
    await capture(fixture, '06-narrow-scrolled-dark')

    // 7. Empty conversation has no overflow and no fades.
    topic.messages = []
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await expect(fixture.locator('.conversation-empty')).toBeVisible()
    await expect
      .poll(async () => {
        const m = await readLayout()
        return { overflows: m.overflows, topFade: m.topFade, bottomFade: m.bottomFade }
      })
      .toEqual({ overflows: false, topFade: 0, bottomFade: 0 })
  } finally {
    await fixture.close()
  }
})
