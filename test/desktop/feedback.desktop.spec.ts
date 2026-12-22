import { expect, type Locator } from '@playwright/test'
import type { Activity } from '../../src/shared/contracts'
import { feedbackApproval, feedbackState, updateFeedback } from '../support/feedback'
import { test } from '../support/feedback-test'
import { setAppearance } from '../support/settings'

test('bottom approval navigation preserves selection, answers and drafts across updates and conversations', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.approvals = [
    feedbackApproval('question', {
      kind: 'question',
      title: 'Choose approach',
      allowFreeform: true,
    }),
    feedbackApproval('second'),
    feedbackApproval('third'),
  ]
  const page = await openFeedback(state)
  const queue = page.getByRole('region', { name: 'Pending approvals', exact: true })
  const answer = queue.getByRole('textbox', {
    name: 'Freeform answer Choose approach',
    exact: true,
  })
  await expect(queue.locator('.approval-card')).toHaveCount(1)
  await expect(page.locator('.workspace > .approval-queue')).toHaveCount(0)
  await expect(queue.getByRole('button', { name: 'Answer', exact: true })).toBeDisabled()
  await answer.fill('Keep the local approach')
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep my draft')
  await queue.getByRole('button', { name: 'Next approval', exact: true }).click()
  await expect(queue.getByRole('heading', { name: 'Permission second', exact: true })).toBeVisible()
  state.approvals.unshift(feedbackApproval('new'))
  await updateFeedback(page, state)
  await expect(queue.getByRole('heading', { name: 'Permission second', exact: true })).toBeVisible()
  await expect(queue.getByLabel('Request 3 of 4', { exact: true })).toBeVisible()
  await queue.getByRole('button', { name: 'Previous approval', exact: true }).press('ArrowLeft')
  await expect(answer).toHaveValue('Keep the local approach')
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await expect(answer).toHaveValue('Keep the local approach')
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Keep my draft',
  )
  await page.getByRole('button', { name: 'Other topic', exact: true }).click()
  await expect(answer).toHaveValue('Keep the local approach')
  await expect(queue.locator('.approval-origin')).toContainText('Current topic')
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
})

test('approval errors retain the request and a deliberate response cannot approve the next card', async ({
  openFeedback,
}) => {
  const state = feedbackState()
  state.approvals = [
    feedbackApproval('question', {
      kind: 'question',
      title: 'Choose approach',
      allowFreeform: true,
    }),
  ]
  const page = await openFeedback(state)
  const queue = page.getByRole('region', { name: 'Pending approvals', exact: true })
  const answer = queue.getByRole('textbox', {
    name: 'Freeform answer Choose approach',
    exact: true,
  })
  await answer.fill('Explicit answer')
  await page.evaluate(() =>
    Reflect.get(window.cohort, 'setResponseError')('Fixture response rejected'),
  )
  await queue.getByRole('button', { name: 'Answer', exact: true }).click()
  await expect(page.locator('.error-banner')).toContainText('Fixture response rejected')
  await expect(answer).toHaveValue('Explicit answer')
  await page.evaluate(() => {
    Reflect.get(window.cohort, 'setResponseError')(null)
    Reflect.get(window.cohort, 'setResponseBlocked')(true)
  })
  await queue.getByRole('button', { name: 'Answer', exact: true }).click()
  await expect(queue.getByRole('button', { name: 'Responding...', exact: true })).toBeDisabled()
  await expect(answer).toBeDisabled()
  state.approvals.push(feedbackApproval('next'))
  await updateFeedback(page, state)
  await expect(queue.getByRole('heading', { name: 'Choose approach', exact: true })).toBeVisible()
  await page.evaluate(() => Reflect.get(window.cohort, 'setResponseBlocked')(false))
  await expect(queue.getByRole('heading', { name: 'Permission next', exact: true })).toBeVisible()
  await expect(queue).toBeFocused()
  expect(await page.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
    expect.objectContaining({ approvalId: 'question', approved: true, answer: 'Explicit answer' }),
    expect.objectContaining({ approvalId: 'question', approved: true, answer: 'Explicit answer' }),
  ])
  await page.keyboard.press('Enter')
  await expect(queue.getByRole('heading', { name: 'Permission next', exact: true })).toBeVisible()
  await queue.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(queue).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
})

test('runtime and decision history stay lightweight inside the transcript while approvals fit the minimum window', async ({
  openFeedback,
  application,
}) => {
  const state = feedbackState()
  const now = Date.now()
  state.discussions[0]!.messages = [
    {
      id: 'question',
      memberId: null,
      recipientId: 'coordinator',
      role: 'user',
      content: 'Inspect the project.',
      status: 'complete',
      createdAt: now - 20_000,
    },
  ]
  state.activities = [
    {
      id: 'tool',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'coordinator',
      label: 'Read project',
      detail: 'feature.ts',
      status: 'running',
      createdAt: now - 19_000,
    },
    {
      id: 'decision',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'coordinator',
      kind: 'approval',
      label: 'Allowed: Run check',
      detail: 'Authorization only. Execution is recorded separately.',
      status: 'complete',
      createdAt: now - 16_000,
    },
  ]
  state.agentRuns = [
    {
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'reviewer',
      owner: 'coordinator',
      phase: 'delegation',
      startedAt: now - 18_000,
      lastActivityAt: now - 5_000,
    },
  ]
  state.approvals = [
    feedbackApproval('first', { detail: 'Long command details.\n'.repeat(50) }),
    feedbackApproval('second'),
  ]
  const page = await openFeedback(state)
  const transcript = page.locator('.conversation')
  const groupSummary = transcript.locator('.activity-group > summary')
  const tool = transcript.locator('[data-timeline-id="tool"]')
  const toolSummary = tool.locator(':scope > summary')
  const detail = tool.getByText('feature.ts', { exact: true })
  await expect(groupSummary).toHaveText('Working on 1 step')
  await toolSummary.press('Enter')
  await expect(detail).toBeVisible()

  const activity = state.activities[0]!
  activity.status = 'complete'
  activity.completedAt = now - 17_000
  await updateFeedback(page, state)
  await expect(groupSummary).toBeHidden()
  await expect(transcript.getByText('Completed 1 step', { exact: true })).toHaveCount(0)
  await expect(toolSummary).toBeFocused()
  await expect(detail).toBeVisible()
  await toolSummary.press('Enter')
  await expect(toolSummary).toBeInViewport()
  await expect(detail).toBeHidden()
  await expect(transcript.locator('.timeline-time')).toHaveCount(0)
  await page.screenshot({
    path: test.info().outputPath('single-completed-activity.png'),
    scale: 'css',
    animations: 'disabled',
  })
  await expect(transcript.locator('.approval-record')).toContainText(
    'Coordinator / Allowed: Run check',
  )
  await expect(transcript.locator('.project-activity')).toContainText('Reviewer is busy')
  await expect(transcript.locator('.project-activity')).not.toContainText('Elapsed')
  await expect(transcript.locator('.project-activity')).not.toContainText('ago')
  await expect(page.locator('.workspace > .project-activity')).toHaveCount(0)
  await page.reload()
  await expect(transcript.locator('.approval-record')).toContainText('Allowed: Run check')

  const window = await application.browserWindow(page)
  await window.evaluate((native) => native.setSize(900, 620))
  await window.dispose()
  await expect.poll(() => page.evaluate(() => innerWidth <= 900 && innerHeight <= 620)).toBe(true)
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Keep this draft editable.\n'.repeat(18))
  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    const layout = await page.evaluate(() => {
      const bounds = (selector: string) => {
        const element = document.querySelector(selector)
        if (!element) throw new Error(`Missing feedback element: ${selector}`)
        return element.getBoundingClientRect()
      }
      const history = bounds('.conversation-history')
      const queue = bounds('.approval-queue')
      const composer = bounds('.composer-wrap')
      return {
        historyHeight: history.height,
        panelFits: queue.height <= innerHeight * 0.38 + 1,
        belowHistory: queue.top >= history.bottom - 1,
        aboveComposer: queue.bottom <= composer.top + 1,
        pageOverflow: document.documentElement.scrollWidth > innerWidth,
      }
    })
    expect(layout).toMatchObject({
      panelFits: true,
      belowHistory: true,
      aboveComposer: true,
      pageOverflow: false,
    })
    expect(layout.historyHeight).toBeGreaterThan(0)
    for (const selector of [
      '.approval-response .primary',
      '.approval-response button:first-child',
      '.send-button',
    ]) {
      expect(
        await page.locator(selector).evaluate((element) => {
          const box = element.getBoundingClientRect()
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return box.top >= 0 && box.bottom <= innerHeight && hit !== null && element.contains(hit)
        }),
      ).toBe(true)
    }
    await test.info().attach(`conversation-feedback-${theme}`, {
      body: await page.screenshot({
        path: test.info().outputPath(`conversation-feedback-${theme}.png`),
      }),
      contentType: 'image/png',
    })
  }
})

async function expectToolSummaryAxis(summary: Locator, labelSelector: string) {
  const offset = await summary.evaluate((element, selector) => {
    const icon = element.querySelector('.activity-icon')
    const label = element.querySelector(selector)
    if (!icon || !label) throw new Error('Missing tool summary icon or label.')
    const center = (node: Element) => {
      const { top, height } = node.getBoundingClientRect()
      return top + height / 2
    }
    // The empty inline block measures the first line's cap-height above its baseline.
    const cap = document.createElement('span')
    cap.style.cssText = 'display: inline-block; inline-size: 0; block-size: 1cap'
    label.prepend(cap)
    const difference = center(cap) - center(icon)
    cap.remove()
    return difference
  }, labelSelector)
  expect
    .soft(Math.abs(offset), `${summary} ${labelSelector} center offset`)
    .toBeLessThanOrEqual(0.5)
}

test('tool activity summaries disclose individual results in the transcript', async ({
  openFeedback,
  application,
}, info) => {
  const state = feedbackState()
  const settings = state.settings
  if (!settings) throw new Error('Missing feedback fixture settings.')
  state.discussions[0]!.messages = [
    {
      id: 'tool-prompt',
      role: 'user',
      memberId: null,
      recipientId: 'coordinator',
      content: 'Inspect the project, preview the config change, and check the linked issue.',
      status: 'complete',
      createdAt: 1,
    },
  ]
  const records = [
    {
      id: 'file-read',
      label: 'filesystem__read_text_file',
      args: { path: 'src/config.ts', head: 24 },
      result: 'export const pageSize = 20;',
      authorization: 'discussion',
    },
    {
      id: 'file-search',
      label: 'filesystem/search_files',
      args: { path: 'src', pattern: '*.test.ts' },
      result: 'src/config.test.ts\nsrc/routing.test.ts',
    },
    {
      id: 'git-status',
      label: 'git/git_status',
      args: { repo_path: 'relay' },
      result: 'On branch main. Working tree clean.',
    },
    {
      id: 'file-edit',
      label: 'filesystem_edit_file',
      args: { path: 'src/config.ts' },
      result: '-export const pageSize = 20;\n+export const pageSize = 25;',
    },
    {
      id: 'shell-test',
      label: 'builtin/shell',
      args: {
        description: 'Verify the updated page size',
        command: 'npm test -- src/config.test.ts --run',
      },
      status: 'failed',
      result: 'config.test.ts: expected 25, received 20\nExit code: 1',
      authorization: 'allow_all',
    },
    {
      id: 'mcp-ticket',
      label: 'plugin_0123456789abcdef/get_issue',
      args: { issueId: 'DEMO-42' },
      result: 'DEMO-42: Update the default page size.',
    },
  ] satisfies Array<{
    id: string
    label: string
    args: object
    status?: Activity['status']
    result: string
    authorization?: Activity['toolAuthorization']
  }>
  state.activities = records.map((record, position) => ({
    id: record.id,
    projectId: 'project',
    discussionId: 'discussion',
    runId: 'tool-run',
    memberId: 'coordinator',
    label: record.label,
    detail: '',
    kind: 'tool',
    status: 'status' in record ? (record.status ?? 'complete') : 'complete',
    createdAt: position + 2,
    toolArguments: JSON.stringify(record.args, null, 2),
    toolResult: record.result,
    toolAuthorization: 'authorization' in record ? record.authorization : undefined,
  }))
  state.toolCatalog = [
    {
      id: 'plugin_0123456789abcdef/get_issue',
      name: 'plugin_0123456789abcdef__get_issue',
      provider: 'Issue Tracker',
      defaultPermission: 'ask',
      mcpPluginId: 'issue-tracker',
    },
  ]
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  const resize = async (width: number, height: number) => {
    await nativeWindow.evaluate((native, size) => native.setSize(...size), [width, height] as const)
    await expect
      .poll(() =>
        page.evaluate((size) => innerWidth <= size.width && innerHeight <= size.height, {
          width,
          height,
        }),
      )
      .toBe(true)
  }
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(`${name}.png`), scale: 'css', animations: 'disabled' })
  await resize(1120, 760)
  await setAppearance(page, 'light')
  settings.global.appearance = 'light'
  const appearance = page.locator('html')
  await expect(appearance).toHaveAttribute('data-theme', 'light')
  const transcript = page.locator('.conversation')
  const group = transcript.locator('.tool-read-group')
  const groupSummary = group.locator(':scope > summary')
  const file = transcript.locator('[data-timeline-id="file-read"]')
  const fileSummary = file.locator(':scope > summary')
  const edit = transcript.locator('[data-timeline-id="file-edit"] > summary')
  const shell = transcript.locator('[data-timeline-id="shell-test"]')
  const shellSummary = shell.locator(':scope > summary')
  const ticket = transcript.locator('[data-timeline-id="mcp-ticket"]')
  const ticketSummary = ticket.locator(':scope > summary')
  const fileResult = file.getByText('export const pageSize = 20;', { exact: true })
  const fileAuthorization = file.getByText('Saved discussion grant', { exact: true })
  const shellAuthorization = shell.getByText('Allow all for this discussion', { exact: true })
  const groupTitle = groupSummary.locator('.activity-group-label')
  await expect(groupTitle).toHaveText('Read files · Searched files · Checked Git status')
  await expect(groupSummary).not.toContainText('Coordinator')
  await expect(shellSummary).not.toContainText('Coordinator')
  await expect(groupTitle).toHaveCSS('font-weight', '400')
  await expect(groupTitle).toHaveCSS('font-size', '10px')
  await expect(group).not.toHaveAttribute('open')
  await expect(edit).toContainText('Edit file')
  await expect(shellSummary).toContainText('Verify the updated page size')
  await expect(edit).toContainText('src/config.ts')
  await expect(shellSummary).toContainText('npm test')
  await expect(shellSummary).toContainText('Failed')
  await expect(shellAuthorization).toBeHidden()
  await expect(ticketSummary).toContainText('Issue Tracker')
  await expect(ticketSummary).not.toContainText('plugin_0123456789abcdef')
  await expectToolSummaryAxis(groupSummary, '.activity-group-label')
  await expectToolSummaryAxis(shellSummary, '.tool-activity-status')
  for (const row of [groupSummary, edit, shellSummary]) {
    const gap = await row.evaluate((summary) => {
      const arrow = summary.querySelector('.timeline-chevron')!
      const range = document.createRange()
      range.selectNode(arrow.previousSibling!)
      return arrow.getBoundingClientRect().left - range.getBoundingClientRect().right
    })
    expect(gap).toBeGreaterThanOrEqual(4)
    expect(gap).toBeLessThanOrEqual(6)
  }
  await capture('01-overview')
  await groupSummary.click()
  const fileTitle = fileSummary.locator('.tool-activity-action')
  await expect(fileTitle).toHaveText('Read file')
  await expect(fileTitle).toHaveCSS('font-weight', '400')
  await expect(fileTitle).toHaveCSS('font-size', '10px')
  await expect(fileSummary).toContainText('src/config.ts')
  await expect(fileSummary).not.toContainText('filesystem__read_text_file')
  await expect(fileSummary).toBeInViewport()
  await expect(transcript.locator('[data-timeline-id="file-search"] > summary')).toContainText(
    '*.test.ts in src',
  )
  await expect(fileResult).toBeHidden()
  await expect(fileAuthorization).toBeHidden()
  await expectToolSummaryAxis(fileSummary, '.tool-activity-action')
  await expectToolSummaryAxis(fileSummary, '.tool-activity-target')
  await capture('02-actions')
  await fileSummary.press('Enter')
  await expect(file.getByText('filesystem__read_text_file', { exact: true })).toBeVisible()
  await expect(file.getByText('Coordinator', { exact: true })).toBeVisible()
  await expect(fileResult).toBeVisible()
  await expect(fileResult).toBeInViewport()
  await expect(fileAuthorization).toBeInViewport()
  await capture('03-file-detail')

  const git = state.activities[2]!
  git.status = 'running'
  await updateFeedback(page, state)
  await expect(transcript.locator('[data-timeline-id="git-status"] > summary')).toContainText(
    'Running',
  )
  await expect(fileSummary).toBeFocused()
  await expect(fileResult).toBeVisible()
  git.status = 'complete'
  await updateFeedback(page, state)
  await expect(groupSummary).toBeVisible()
  await expect(fileResult).toBeVisible()
  await fileSummary.click()

  await resize(900, 620)
  const longPath =
    'src/workspace/conversation/history/fixtures/archived/transcripts/appearance/configuration.ts'
  state.activities[3]!.toolArguments = JSON.stringify({ path: longPath, dryRun: true })
  await updateFeedback(page, state)
  await setAppearance(page, 'dark')
  settings.global.appearance = 'dark'
  await expect(appearance).toHaveAttribute('data-theme', 'dark')
  const editAction = edit.locator('.tool-activity-action')
  const editTarget = edit.locator('.tool-activity-target')
  await expect(editTarget).toHaveText(longPath)
  const [actionBox, targetBox] = await Promise.all([
    editAction.boundingBox(),
    editTarget.boundingBox(),
  ])
  if (!actionBox || !targetBox) throw new Error('Missing wrapped tool summary bounds.')
  expect(targetBox.y).toBeGreaterThanOrEqual(actionBox.y + actionBox.height)
  await expectToolSummaryAxis(edit, '.tool-activity-action')
  await expectToolSummaryAxis(ticketSummary, '.tool-activity-action')
  await expect(edit).toBeInViewport()
  await capture('alignment-narrow-dark')
  await ticketSummary.click()
  const ticketResult = ticket.getByText('DEMO-42: Update the default page size.', { exact: true })
  await expect(ticketResult).toBeVisible()
  await expect(ticket.getByText('plugin_0123456789abcdef/get_issue', { exact: true })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true)
  await capture('04-mcp-detail-narrow-dark')
  state.toolCatalog = []
  await updateFeedback(page, state)
  await expect(appearance).toHaveAttribute('data-theme', 'dark')
  await expect(ticketSummary).toContainText('MCP')
  await expect(ticketResult).toBeVisible()
  await ticketSummary.click()
  await shellSummary.click()
  await shellAuthorization.scrollIntoViewIfNeeded()
  await expect(shellSummary).toContainText('Failed')
  await expect(shellSummary).toBeInViewport()
  await expect(shell.getByText('Exit code: 1')).toBeInViewport()
  await expect(shellAuthorization).toBeInViewport()
  await capture('05-failed-tool-narrow-dark')
  await shellSummary.click()
  const command = 'npm test -- src/config.test.ts --run'
  const purpose = '重新构建并验证输入框布局，检查窄窗口下的换行和按钮对齐。'
  const call = state.activities[4]!
  call.status = 'running'
  call.toolArguments = JSON.stringify({ description: purpose.repeat(10), command })
  await updateFeedback(page, state)
  await expect(shellSummary).toContainText('Running')
  const action = shellSummary.locator('.tool-activity-action')
  const preview = shellSummary.locator('.tool-activity-target')
  await expect(action).toHaveText(purpose.repeat(10))
  await expect(preview).toHaveText(/^npm test .*…$/)
  const lines = await action.evaluate(
    (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
  )
  expect(lines).toBeCloseTo(2, 1)
  const [purposeBox, commandBox] = await Promise.all([action.boundingBox(), preview.boundingBox()])
  if (!purposeBox || !commandBox) throw new Error('Missing command summary bounds.')
  expect(commandBox.y).toBeGreaterThanOrEqual(purposeBox.y + purposeBox.height - 1)
  await shellSummary.scrollIntoViewIfNeeded()
  await capture('06-running-narrow-dark')
  call.toolArguments = JSON.stringify({ description: purpose.repeat(3), command: 'npm test' })
  await updateFeedback(page, state)
  await expect(preview).toHaveText('npm test')
  const inline = await action.evaluate((el) => {
    const last = Array.from(el.getClientRects()).at(-1)!
    const code = el.parentElement!.querySelector('code')!.getBoundingClientRect()
    const arrow = el.parentElement!.querySelector('.timeline-chevron')!.getBoundingClientRect()
    const status = el.parentElement!.querySelector('.tool-activity-status')!.getBoundingClientRect()
    return (
      Math.abs(code.top + code.height / 2 - last.top - last.height / 2) < 3 &&
      code.left >= last.right &&
      Math.abs(arrow.top + arrow.height / 2 - code.top - code.height / 2) < 1 &&
      arrow.left - status.right <= 6
    )
  })
  expect(inline).toBe(true)
  await capture('07-inline-narrow-dark')
  await nativeWindow.dispose()
})

test('HITL question choices render flat radio options with scrollable overflow, keyboard preservation, and IME-safe custom submit', async ({
  openFeedback,
  application,
}) => {
  const longChoices = [
    'Use the existing local cache and revalidate in the background after startup completes',
    'Fetch fresh configuration from the upstream service before initializing workspace plugins',
    'Prompt per workspace and store the override in user-data storage without touching the repository',
    'Run the migration dry-run first and attach a full diff summary before applying any writes',
    'Defer background indexing until the active discussion finishes streaming its current turn',
    'Keep the current conservative defaults and log diagnostic timings to the session trace only',
  ]
  const state = feedbackState()
  state.approvals = [
    feedbackApproval('hitl-hybrid', {
      kind: 'question',
      title: 'How should the workspace handle long-running configuration synchronization?',
      detail: '',
      choices: longChoices,
      allowFreeform: true,
    }),
    feedbackApproval('hitl-fixed', {
      kind: 'question',
      title: 'Confirm deployment target',
      detail: '',
      choices: ['Staging environment', 'Production environment'],
      allowFreeform: false,
    }),
  ]
  const page = await openFeedback(state)
  const queue = page.getByRole('region', { name: 'Pending approvals', exact: true })
  const card = queue.locator('.approval-card')
  const body = card.locator('.approval-card-body')
  const answerButton = card.getByRole('button', { name: 'Answer', exact: true })
  const customRadio = card.getByRole('radio', { name: 'Custom answer', exact: true })
  const customInput = card.getByRole('textbox', {
    name: 'Freeform answer How should the workspace handle long-running configuration synchronization?',
    exact: true,
  })

  await expect(card.locator('select')).toHaveCount(0)
  await expect(card.locator('.approval-request')).toHaveCount(0)
  await expect(answerButton).toBeDisabled()

  // At standard desktop height, all 6 choices + inline custom input fit without internal scrolling.
  expect(
    await body.evaluate((element) => ({
      overflowsY: element.scrollHeight > element.clientHeight,
      overflowsX: element.scrollWidth > element.clientWidth,
    })),
  ).toEqual({ overflowsY: false, overflowsX: false })

  // Selecting a choice, writing a custom draft, and switching back preserves custom text.
  const firstChoice = card.getByRole('radio', { name: longChoices[0]!, exact: true })
  const secondChoice = card.getByRole('radio', { name: longChoices[1]!, exact: true })
  await firstChoice.check()
  await expect(firstChoice).toBeChecked()
  await expect(answerButton).toBeEnabled()

  await customInput.fill('Sync only on explicit refresh')
  await expect(customRadio).toBeChecked()
  await expect(firstChoice).not.toBeChecked()

  await secondChoice.check()
  await expect(secondChoice).toBeChecked()
  await expect(customInput).toHaveValue('Sync only on explicit refresh')

  // Tabbing past the custom input after picking a radio choice must not clear or override it.
  await secondChoice.focus()
  await page.keyboard.press('Tab')
  await expect(customInput).toBeFocused()
  await expect(secondChoice).toBeChecked()
  await expect(customRadio).not.toBeChecked()

  // Verify fallback scrolling and pinned title/actions at minimum window across both themes.
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((native) => native.setSize(900, 620))
  await nativeWindow.dispose()
  await expect.poll(() => page.evaluate(() => innerWidth <= 900 && innerHeight <= 620)).toBe(true)

  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    const layout = await page.evaluate(() => {
      const bounds = (selector: string) => {
        const element = document.querySelector(selector)
        if (!element) throw new Error(`Missing feedback element: ${selector}`)
        return element.getBoundingClientRect()
      }
      const history = bounds('.conversation-history')
      const queue = bounds('.approval-queue')
      const composer = bounds('.composer-wrap')
      return {
        historyHeight: history.height,
        panelFits: queue.height <= innerHeight * 0.68 + 1,
        leavesTranscriptVisible: queue.top > history.top + 40,
        aboveComposer: queue.bottom <= composer.top + 1,
        pageOverflow: document.documentElement.scrollWidth > innerWidth,
      }
    })
    expect(layout).toMatchObject({
      panelFits: true,
      leavesTranscriptVisible: true,
      aboveComposer: true,
      pageOverflow: false,
    })
    expect(layout.historyHeight).toBeGreaterThan(0)
    const metrics = await body.evaluate((element) => {
      element.scrollTop = 0
      const topScroll = element.scrollTop
      element.scrollTop = element.scrollHeight
      const bottomScroll = element.scrollTop
      return {
        overflowsY: element.scrollHeight > element.clientHeight,
        overflowsX: element.scrollWidth > element.clientWidth,
        canScroll: bottomScroll > topScroll,
      }
    })
    expect(metrics).toEqual({ overflowsY: true, overflowsX: false, canScroll: true })
    for (const selector of [
      '.approval-card-heading h3',
      '.approval-response .primary',
      '.approval-response button:first-child',
    ]) {
      expect(
        await card.locator(selector).evaluate((element) => {
          const box = element.getBoundingClientRect()
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return box.top >= 0 && box.bottom <= innerHeight && hit !== null && element.contains(hit)
        }),
      ).toBe(true)
    }
  }

  // Clicking the custom input restores custom mode; IME-composing Enter must not submit.
  await customInput.scrollIntoViewIfNeeded()
  await customInput.click()
  await expect(customRadio).toBeChecked()
  await customInput.evaluate((input) => {
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await expect(card).toHaveAttribute('data-approval-id', 'hitl-hybrid')
  const respondCommands = () =>
    page.evaluate(() =>
      Reflect.get(window.cohort, 'commands')().filter(
        (item: { type?: string }) => item.type === 'respond',
      ),
    )
  expect(await respondCommands()).toEqual([])

  // Normal Enter submits the active custom answer and advances to the choices-only question.
  await customInput.press('Enter')
  await expect(card).toHaveAttribute('data-approval-id', 'hitl-fixed')
  await expect(card.locator('select')).toHaveCount(0)
  await expect(card.getByRole('textbox')).toHaveCount(0)
  await expect(card.getByRole('radio', { name: 'Custom answer', exact: true })).toHaveCount(0)
  await expect(answerButton).toBeDisabled()
  await card.getByRole('radio', { name: 'Staging environment', exact: true }).check()
  await expect(answerButton).toBeEnabled()
  await answerButton.click()
  await expect(queue).toHaveCount(0)
  expect(await respondCommands()).toEqual([
    expect.objectContaining({
      type: 'respond',
      approvalId: 'hitl-hybrid',
      approved: true,
      answer: 'Sync only on explicit refresh',
    }),
    expect.objectContaining({
      type: 'respond',
      approvalId: 'hitl-fixed',
      approved: true,
      answer: 'Staging environment',
    }),
  ])
})
