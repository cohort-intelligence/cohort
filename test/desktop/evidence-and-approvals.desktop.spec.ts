import { openRoster } from '../support/settings'
import { expect, test } from '@playwright/test'
import { resizeWorkbench } from '../support/workbench'
import {
  page,
  interactionState,
  fixtureWindow,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('UX evidence ignores late file results and failures after selections, Back and close', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.discussions[0]!.contextFiles = ['feature.ts', 'notes.txt']
  const fixture = await fixtureWindow(state)
  try {
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setFileReadsBlocked')(true))
    const first = fixture
      .locator('.context-chip')
      .getByRole('button', { name: 'feature.ts', exact: true })
    const second = fixture
      .locator('.context-chip')
      .getByRole('button', { name: 'notes.txt', exact: true })
    await first.click()
    await expect(fixture.locator('.workbench-file-preview')).toContainText('Reading file')
    await resizeWorkbench(fixture, 360)
    await second.click()
    await expect
      .poll(() => fixture.evaluate(() => Reflect.get(window.cohort, 'pendingFileReads')()))
      .toContain('notes.txt')
    await fixture.evaluate(() => Reflect.get(window.cohort, 'releaseFileRead')('notes.txt'))
    await expect(fixture.locator('.workbench-preview-path')).toHaveText('notes.txt')
    await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'releaseFileRead')('feature.ts', 'Stale request failed'),
    )
    await expect(fixture.locator('.workbench-preview-path')).toHaveText('notes.txt')
    await expect(fixture.locator('.workbench-file-preview')).not.toContainText(
      'Stale request failed',
    )
    await fixture.getByRole('button', { name: 'Back to files', exact: true }).click()
    await first.click()
    await expect
      .poll(() => fixture.evaluate(() => Reflect.get(window.cohort, 'pendingFileReads')()))
      .toContain('feature.ts')
    await fixture.getByRole('button', { name: 'Back to files', exact: true }).click()
    await fixture.evaluate(() => Reflect.get(window.cohort, 'releaseFileRead')('feature.ts'))
    await expect(fixture.locator('.workbench-preview-path')).toHaveCount(0)
    await expect(
      fixture.getByRole('textbox', { name: 'Filter project files', exact: true }),
    ).toBeVisible()
    await first.click()
    await expect
      .poll(() => fixture.evaluate(() => Reflect.get(window.cohort, 'pendingFileReads')()))
      .toContain('feature.ts')
    await fixture.getByRole('button', { name: 'Close Files tab', exact: true }).click()
    await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'releaseFileRead')('feature.ts', 'Closed request failed'),
    )
    await expect(fixture.locator('.error-banner')).toHaveCount(0)
    await expect(fixture.getByRole('complementary', { name: 'Workspace tools' })).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('UX approval summaries preserve answers and require explicit individual responses', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const project = state.projects[0]!
  state.approvals = [
    {
      id: 'question-approval',
      projectId: project.id,
      discussionId: state.discussions[0]!.id,
      runId: null,
      memberId: 'coordinator',
      kind: 'question',
      title: 'Select approach',
      detail: 'Choose one approach explicitly.',
      choices: ['Local'],
      allowFreeform: true,
    },
    {
      id: 'permission-approval',
      projectId: project.id,
      discussionId: state.discussions[0]!.id,
      runId: null,
      memberId: 'implementer',
      kind: 'permission',
      title: 'Read files',
      detail: 'Read permission request.',
      choices: [],
      allowFreeform: false,
    },
  ]
  state.discussions[0]!.messages = [
    {
      id: 'failed-response',
      memberId: 'reviewer',
      role: 'assistant',
      content: 'Failed fixture response',
      status: 'error',
      createdAt: 1,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const inbox = fixture.getByRole('region', { name: 'Pending approvals', exact: true })
    await expect(inbox).toContainText('2 approvals need your attention')
    await expect(inbox.locator('.approval-card')).toHaveCount(1)
    await expect(inbox.locator('details[open]')).toHaveCount(0)
    await openRoster(fixture)
    await expect(fixture.getByRole('tab', { name: 'Coordinator', exact: true })).toContainText(
      'Needs approval',
    )
    await expect(fixture.getByRole('tab', { name: 'Reviewer', exact: true })).toContainText(
      'Failed',
    )
    const question = inbox.locator('.approval-card').filter({ hasText: 'Select approach' })
    await expect(question.locator('select')).toHaveCount(0)
    await expect(question.getByRole('radio', { name: 'Local', exact: true })).toBeVisible()
    await expect(question.getByRole('radio', { name: 'Custom answer', exact: true })).toBeVisible()
    await expect(question.getByRole('button', { name: 'Answer', exact: true })).toBeDisabled()
    await question
      .getByRole('textbox', { name: 'Freeform answer Select approach', exact: true })
      .fill('Use the local approach')
    await expect(question.getByRole('radio', { name: 'Custom answer', exact: true })).toBeChecked()
    await question.locator('summary').click()
    await expect(question.locator('details[open]')).toHaveCount(1)
    await inbox.getByRole('button', { name: 'Next approval', exact: true }).click()
    const permission = inbox.locator('.approval-card').filter({ hasText: 'Read files' })
    await expect(permission.locator('details[open]')).toHaveCount(1)
    await expect(permission.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible()
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    await inbox.getByRole('button', { name: 'Previous approval', exact: true }).click()
    await expect(question.locator('details[open]')).toHaveCount(1)
    await expect(question.getByRole('radio', { name: 'Custom answer', exact: true })).toBeChecked()
    await expect(
      question.getByRole('textbox', { name: 'Freeform answer Select approach', exact: true }),
    ).toHaveValue('Use the local approach')
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
    await question.getByRole('button', { name: 'Answer', exact: true }).click()
    await expect(inbox).toContainText('1 approval needs your attention')
    await expect(permission.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
      expect.objectContaining({
        type: 'respond',
        approvalId: 'question-approval',
        approved: true,
        answer: 'Use the local approach',
      }),
    ])
  } finally {
    await fixture.close()
  }
})
