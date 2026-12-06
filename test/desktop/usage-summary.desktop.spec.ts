import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { feedbackState, updateFeedback } from '../support/feedback'
import { executionFixture } from '../support/renderer'
import { setAppearance } from '../support/settings'
import type { Execution } from '../../src/shared/contracts'

function execution(overrides: Partial<Execution>): Execution {
  return { ...executionFixture(), ...overrides }
}

test('the Usage summary keeps the latest finish time when expanded in both themes', async ({
  openFeedback,
}, info) => {
  const snapshot = feedbackState()
  const baseTime = Date.UTC(2026, 10, 24, 14, 18, 16)
  const lastFinishedAt = baseTime + 104_000
  snapshot.discussions[0]!.messages = [
    {
      id: 'question',
      role: 'user',
      memberId: null,
      content: 'Add input validation to the import command and have it reviewed.',
      createdAt: baseTime + 1_000,
      status: 'complete',
    },
    {
      id: 'answer',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'Validation is in place and the Reviewer found no remaining problems.',
      createdAt: baseTime + 95_000,
      status: 'complete',
    },
  ]
  snapshot.executions = [
    execution({
      id: 'first',
      startedAt: baseTime + 1_000,
      completedAt: baseTime + 95_000,
      usage: { inputTokens: 48_200, outputTokens: 3_180, cachedInputTokens: 41_000, costUsd: 0.21 },
    }),
    execution({
      id: 'review',
      parentRunId: 'first',
      memberId: 'reviewer',
      startedAt: baseTime + 40_000,
      completedAt: baseTime + 71_000,
      usage: { inputTokens: 12_400, outputTokens: 860 },
    }),
    execution({
      id: 'unmeasured',
      startedAt: baseTime + 100_000,
      completedAt: lastFinishedAt,
      status: 'failed',
    }),
    execution({
      id: 'running',
      startedAt: baseTime + 110_000,
      completedAt: null,
      status: 'running',
    }),
    execution({
      id: 'elsewhere',
      discussionId: 'other-discussion',
      status: 'running',
      completedAt: null,
    }),
  ]
  const page = await openFeedback(snapshot)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  const usage = page.locator('.conversation .usage-summary')
  const heading = usage.locator(':scope > summary')
  const finishTime = heading.locator('time')
  const reply = page.locator('[data-timeline-id="answer"] .markdown')
  const rows = usage.locator('tbody tr')
  const localFinish = await page.evaluate(
    (timestamp) =>
      new Date(timestamp).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    lastFinishedAt,
  )
  const unmeasuredSummary = `Run details: 3 runs Completed at ${localFinish}`
  const measuredSummary = `${unmeasuredSummary} 60.6k in / 4.0k out $0.21 est.`

  for (const theme of ['light', 'dark'] as const) {
    await updateFeedback(page, snapshot)
    await page.setViewportSize(
      theme === 'light' ? { width: 1280, height: 760 } : { width: 760, height: 620 },
    )
    await setAppearance(page, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    // The running invocation is not counted, and the delegated review ran inside the first turn.
    await expect(heading).toHaveAccessibleName(measuredSummary)
    await expect(finishTime).toHaveText(localFinish)
    await expect(finishTime).toHaveAttribute('datetime', new Date(lastFinishedAt).toISOString())
    await expect(usage.locator('table')).not.toBeVisible()
    const target = await heading.evaluate((element) => {
      const { top, width, height } = element.getBoundingClientRect()
      return { top, width, height }
    })
    const replyBottom = await reply.evaluate((element) => element.getBoundingClientRect().bottom)
    const gap = target.top - replyBottom
    expect(gap).toBeGreaterThan(0)
    expect(gap).toBeLessThanOrEqual(6)
    expect(target.height).toBeGreaterThanOrEqual(24)
    if (theme === 'light') {
      expect(target.width).toBeLessThan(await usage.evaluate((element) => element.clientWidth))
    }
    await page.screenshot({ path: info.outputPath(`usage-${theme}.png`), scale: 'css' })

    await heading.focus()
    await page.keyboard.press('Enter')
    await expect(heading).toHaveAccessibleName(measuredSummary)
    await expect(usage.locator('table')).toBeVisible()
    await expect(usage.locator('thead th')).toHaveText([
      'Agent',
      'Runs',
      'Time',
      'Input',
      'Output',
      'Est. cost',
    ])
    await expect(rows.nth(0).locator('th, td')).toHaveText([
      'Coordinator',
      '2',
      '1m 38s',
      '48.2k',
      '3.2k',
      '$0.21',
    ])
    await expect(rows.nth(1).locator('th, td')).toHaveText([
      'Reviewer',
      '1',
      '31s',
      '12.4k',
      '860',
      '–',
    ])
    await expect(usage.locator('p')).toHaveText([
      'Tokens were reported for 2 of 3 runs.',
      'Input includes 41.0k cached tokens.',
    ])
    expect(
      await page
        .locator('.conversation-scroll')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true)
    await page.screenshot({ path: info.outputPath(`usage-${theme}-details.png`), scale: 'css' })

    // Records written before usage existed keep their time and say why tokens are absent.
    await updateFeedback(page, {
      ...snapshot,
      executions: snapshot.executions.map(({ usage: _usage, ...rest }) => rest),
    })
    await expect(heading).toHaveAccessibleName(unmeasuredSummary)
    await expect(usage).toHaveAttribute('open', '')
    await expect(usage.locator('thead th')).toHaveText(['Agent', 'Runs', 'Time', 'Input', 'Output'])
    await expect(rows.nth(1).locator('th, td')).toHaveText(['Reviewer', '1', '31s', '–', '–'])
    await expect(usage.locator('p')).toHaveText(['No token usage was reported for these runs.'])
    await page.screenshot({ path: info.outputPath(`usage-${theme}-unmeasured.png`), scale: 'css' })
    await heading.click()
    await expect(usage.locator('table')).not.toBeVisible()
    await expect(heading).toHaveAccessibleName(unmeasuredSummary)
  }

  // A discussion whose only invocation is still running has nothing to total yet.
  await page.getByRole('button', { name: 'Other topic', exact: true }).click()
  await expect(page.locator('.conversation')).toBeVisible()
  await expect(page.locator('.usage-summary')).toHaveCount(0)
  expect(errors).toEqual([])
})
