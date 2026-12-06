import { expect } from '@playwright/test'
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
      status: 'complete',
      createdAt: now - 19_000,
      completedAt: now - 17_000,
    },
    {
      id: 'decision',
      projectId: 'project',
      discussionId: 'discussion',
      runId: null,
      memberId: 'reviewer',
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
  const group = transcript.locator('.activity-group')
  await expect(group).toContainText('Completed 1 step')
  await expect(group).not.toContainText('in 2s')
  await expect(group).not.toHaveAttribute('open')
  await group.locator(':scope > summary').click()
  await expect(group.locator('[data-timeline-id="tool"]')).toBeVisible()
  await expect(transcript.locator('.timeline-time')).toHaveCount(0)
  await expect(transcript.locator('.approval-record')).toContainText(
    'Reviewer / Allowed: Run check',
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
