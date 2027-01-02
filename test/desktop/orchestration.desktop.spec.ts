import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checkFixture, executionFixture } from '../support/renderer'
import { feedbackApproval } from '../support/feedback'
import { setAppearance } from '../support/settings'
import { openWorkspaceTool } from '../support/workbench'
import {
  page,
  interactionState,
  fixtureWindow,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

const captureDir = process.env.COHORT_REVIEW_SCREENSHOTS_DIR

async function captureStep(target: Page, filename: string): Promise<void> {
  if (!captureDir) return
  await mkdir(captureDir, { recursive: true })
  await target.screenshot({ path: join(captureDir, filename) })
}

test('Coordinator isolates its own conversation, shows clickable subagent call cards, and jumps to subagents on click', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  const discussion = state.discussions[0]!
  const workspace = source.workspace!
  state.knowledge = [
    {
      id: 'confirmed-decision',
      projectId: source.id,
      discussionId: discussion.id,
      content: 'Previously confirmed project decision.',
      createdAt: 1,
      supersedes: null,
    },
  ]
  discussion.messages = [
    {
      id: 'goal',
      role: 'user',
      memberId: null,
      recipientId: 'coordinator',
      content: 'Make the focused change.',
      createdAt: 1,
      sequence: 1,
      status: 'complete',
    },
    {
      id: 'progress',
      role: 'assistant',
      memberId: 'coordinator',
      recipientId: 'coordinator',
      content: 'I am organizing focused implementation and review.',
      createdAt: 2,
      sequence: 2,
      status: 'complete',
    },
    {
      id: 'assignment',
      runId: 'implementation-run',
      role: 'user',
      memberId: 'coordinator',
      recipientId: 'implementer',
      inputSource: 'coordinator',
      content: 'Update the status function.',
      createdAt: 3,
      sequence: 3,
      status: 'complete',
    },
    {
      id: 'implementation',
      runId: 'implementation-run',
      role: 'assistant',
      memberId: 'implementer',
      recipientId: 'implementer',
      content: 'Updated feature.ts and recorded the check output.',
      createdAt: 4,
      sequence: 4,
      status: 'complete',
    },
    {
      id: 'review',
      runId: 'review-run',
      role: 'assistant',
      memberId: 'reviewer',
      recipientId: 'reviewer',
      content: 'Independent review found the intended focused change.',
      createdAt: 5,
      sequence: 5,
      status: 'complete',
    },
    {
      id: 'final',
      role: 'assistant',
      memberId: 'coordinator',
      recipientId: 'coordinator',
      content: 'The requested change is complete and verified.',
      createdAt: 6,
      sequence: 8,
      status: 'complete',
    },
  ]
  state.activities = [
    {
      id: 'call-implementer',
      projectId: source.id,
      discussionId: discussion.id,
      runId: 'run-coord',
      memberId: 'coordinator',
      label: 'app/call_agent',
      detail: '',
      toolArguments: JSON.stringify({
        memberId: 'implementer',
        instruction: 'Update the status function.',
      }),
      kind: 'tool',
      status: 'complete',
      createdAt: 3,
      sequence: 3,
    },
    {
      id: 'call-reviewer',
      projectId: source.id,
      discussionId: discussion.id,
      runId: 'run-coord',
      memberId: 'coordinator',
      label: 'app/call_agent',
      detail: '',
      toolArguments: JSON.stringify({
        memberId: 'reviewer',
        instruction: 'Independently review feature.ts changes.',
        readOnly: true,
      }),
      kind: 'tool',
      status: 'complete',
      createdAt: 5,
      sequence: 6,
    },
  ]
  discussion.messages.push({
    ...discussion.messages[3]!,
    id: 'previous-output',
    runId: 'previous-implementation',
    content: 'Old assignment output',
    createdAt: 0,
  })
  state.executions = [
    {
      ...executionFixture(),
      projectId: source.id,
      discussionId: discussion.id,
      memberId: 'implementer',
      id: 'previous-implementation',
      phase: 'delegation',
      parentRunId: 'run-coord',
      startedAt: 0,
      messageIds: ['previous-output'],
    },
    ...['implementer', 'reviewer'].map((memberId, j) => ({
      ...executionFixture(),
      projectId: source.id,
      discussionId: discussion.id,
      memberId,
      id: j ? 'review-run' : 'implementation-run',
      phase: 'delegation' as const,
      parentRunId: 'run-coord',
      inputMessageId: j ? null : 'assignment',
      startedAt: j ? 5 : 3,
      messageIds: [j ? 'review' : 'implementation'],
    })),
    {
      ...executionFixture(),
      projectId: source.id,
      discussionId: discussion.id,
      workspace,
      codeStateBefore: source.codeState,
      codeStateAfter: source.codeState,
    },
  ]
  const check = {
    ...checkFixture(),
    projectId: source.id,
    discussionId: discussion.id,
    workspace,
    codeState: source.codeState!,
    name: 'check',
    output: 'Fixture check output retained verbatim.',
  }
  state.checks = [
    check,
    {
      ...check,
      id: 'stale-check',
      name: 'lint',
      codeState: { ...check.codeState, id: 'stale-state' },
      output: 'Historical stale output.',
    },
    {
      ...check,
      id: 'other-directory-check',
      name: 'remote',
      workspace: { ...workspace, path: 'Q:\\other-workspace' },
      output: 'Output from the other workspace.',
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    if (captureDir) await setAppearance(fixture, 'light')
    // Coordinator view shows only Coordinator's own messages (3) and clickable subagent call cards,
    // without mixing in Implementer or Reviewer messages or "You -> Coordinator" labels.
    await expect(fixture.locator('.conversation .message')).toHaveCount(3)
    await expect(fixture.locator('.conversation .timeline-time')).toHaveCount(0)
    await expect(fixture.locator('.conversation')).not.toContainText('You \u2192 Coordinator')
    await expect(fixture.locator('.conversation')).not.toContainText(
      'Updated feature.ts and recorded the check output.',
    )
    await expect(fixture.locator('.conversation')).not.toContainText('Independent review found')

    const goal = fixture.locator('[data-timeline-id="goal"]')
    await expect(goal).toHaveAttribute('aria-label', 'You')
    await expect(goal.locator('.message-meta')).toHaveCount(0)
    await goal.click({ button: 'right' })
    await expect(goal.locator('.timeline-time')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    const callImplementer = fixture.getByRole('button', {
      name: 'Open Implementer conversation',
      exact: true,
    })
    const callReviewer = fixture.getByRole('button', {
      name: 'Open Reviewer conversation',
      exact: true,
    })
    await expect(callImplementer).toBeVisible()
    await expect(callImplementer).toContainText('Called Implementer')
    await expect(callImplementer).toContainText('Update the status function.')
    await expect(callReviewer).toBeVisible()
    await expect(callReviewer).toContainText('Consulted Reviewer')
    await goal.click({ button: 'right' })
    await expect(fixture.locator('.conversation .timeline-time')).toHaveCount(0)
    await captureStep(fixture, '01-coordinator-isolated-light.png')

    const scroll = fixture.locator('.conversation-scroll')
    await fixture.locator('.conversation').evaluate((el) => {
      el.style.paddingBottom = '1200px'
    })
    await scroll.evaluate((el) => {
      el.scrollTop = 54
    })
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(54)
    await callImplementer.click()
    await expect(fixture.getByRole('button', { name: /Back to discussion/ })).toContainText(
      'Implementer',
    )
    await expect(fixture.locator('.conversation .message')).toHaveCount(2)
    const assignment = fixture.locator('[data-timeline-id="assignment"]')
    await expect(assignment).toHaveJSProperty('tagName', 'DETAILS')
    await expect(assignment).not.toHaveAttribute('open')
    await expect(assignment.locator('.agent-message-header')).toContainText('From Coordinator')
    await expect(assignment.locator('.agent-message-preview')).toHaveText(
      'Update the status function.',
    )
    const implementation = fixture.locator('[data-timeline-id="implementation"]')
    await expect(implementation).toHaveJSProperty('tagName', 'ARTICLE')
    await expect(implementation).toContainText('Updated feature.ts and recorded the check output.')
    await captureStep(fixture, '02-jumped-subagent-light.png')

    await assignment.click({ button: 'right' })
    await expect(assignment.locator('.timeline-time')).toHaveText(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    )
    await fixture.keyboard.press('Escape')
    await expect(assignment.locator('.timeline-time')).toHaveCount(0)

    await expect(fixture.locator('.conversation')).not.toContainText('Old assignment output')
    await fixture.getByRole('button', { name: 'All member history' }).click()
    await expect(fixture.locator('.conversation')).toContainText('Old assignment output')
    const currentTopic = fixture.getByRole('button', { name: discussion.title, exact: true })
    const draft = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await draft.fill('Keep my draft')
    await currentTopic.click()
    await expect(fixture.getByRole('button', { name: /Back to discussion/ })).toHaveCount(0)
    await expect(draft).toHaveValue('Keep my draft')
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(54)
    await fixture.locator('.conversation').evaluate((el) => {
      el.style.paddingBottom = ''
    })
    await callReviewer.click()
    await expect(fixture.locator('.conversation .message')).toHaveCount(1)
    await expect(fixture.locator('[data-timeline-id="review"]')).toHaveJSProperty(
      'tagName',
      'ARTICLE',
    )
    await expect(fixture.locator('.conversation')).not.toContainText('Updated feature.ts')

    await currentTopic.click()
    await expect(draft).toHaveValue('Keep my draft')
    await expect(fixture.locator('.conversation .message')).toHaveCount(3)
    if (captureDir) {
      await setAppearance(fixture, 'dark')
      await captureStep(fixture, '03-coordinator-isolated-dark.png')
    }

    await expect(fixture.getByRole('button', { name: 'Project tasks', exact: true })).toHaveCount(0)
    await expect(
      fixture.getByRole('button', { name: /Approve execution|Accept result|Apply changes/ }),
    ).toHaveCount(0)
    await expect(fixture.locator('.workspace-header strong')).toHaveText(discussion.title)
    await expect(
      fixture.getByRole('button', {
        name: /^(Shared knowledge|Checks & activity|Confirm a decision|Revise decision)/,
        includeHidden: true,
      }),
    ).toHaveCount(0)
    await expect(fixture.locator('.knowledge-panel')).toHaveCount(0)
    await openWorkspaceTool(fixture, 'Files')
    await expect(fixture.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await openWorkspaceTool(fixture, 'Git Diffs')
    const panel = fixture.getByRole('region', { name: 'Git Diffs', exact: true })
    await expect(fixture.getByRole('navigation', { name: 'Evidence views' })).toHaveCount(0)
    await panel
      .getByRole('button', { name: 'View Changes diff for feature.ts', exact: true })
      .click()
    await expect(panel.getByRole('region', { name: 'Diff for feature.ts' })).toContainText(
      '+Synthetic fixture diff',
    )
    await expect(panel.locator('.candidate-check-summary')).toHaveCount(0)
    await expect(panel).not.toContainText('Execution history')
    await expect(panel.getByRole('button', { name: /^Run /, includeHidden: true })).toHaveCount(0)
    expect(
      (
        await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')() as { type: string }[])
      ).filter((entry) => entry.type !== 'save-appearance'),
    ).toEqual([])
    await fixture.screenshot({ path: test.info().outputPath('shared-team-evidence.png') })
    await fixture.getByRole('button', { name: 'Close Git Diffs tab', exact: true }).click()
    const archived = await fixture.evaluate(() => window.cohort.bootstrap())
    archived.discussions[0]!.archived = true
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), archived)
    await expect(fixture.locator('.workspace-header')).toContainText('Archived / read-only')
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0)
    await fixture.locator('.archived-discussions > summary').click()
    await fixture
      .getByRole('navigation', { name: 'Archived discussions', exact: true })
      .getByRole('button', { name: discussion.title, exact: true })
      .click()
    await expect(fixture.locator('.conversation .message')).toHaveCount(3)
  } finally {
    await fixture.close()
  }
})

test('viewing running work preserves the recipient and quote of a pending reply', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.messages = [
    {
      id: 'review',
      role: 'assistant',
      memberId: 'reviewer',
      content: 'Reuse the request ID.',
      createdAt: 1,
      status: 'complete',
    },
  ]
  state.agentRuns = [
    {
      projectId: topic.projectId,
      discussionId: topic.id,
      memberId: 'coordinator',
      runId: 'active',
      owner: 'user',
      phase: 'discussion',
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await fixture.getByRole('button', { name: 'Reply to Reviewer' }).click()
    const composer = fixture.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill('Why?')
    await fixture.getByRole('button', { name: 'View running discussion' }).click()
    await expect(fixture.locator('.composer-recipient')).toHaveText('@Reviewer')
    await expect(composer).toHaveValue('Why?')
    await expect(fixture.locator('.reply-quote')).toContainText('Reuse the request ID.')
    await captureStep(fixture, '01-running-work-reply.png')
    await composer.press('Enter')
    await expect
      .poll(() => fixture.evaluate(() => Reflect.get(window.cohort, 'commands')()))
      .toContainEqual(
        expect.objectContaining({
          type: 'send',
          discussionId: topic.id,
          memberId: 'reviewer',
          content: expect.stringContaining('> Reuse the request ID.\n\nWhy?'),
        }),
      )
  } finally {
    await fixture.close()
  }
})

test('main discussion shows only the Coordinator recovery answer after a failed turn', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.error = 'Reviewer failed'
  const recovery = {
    ...executionFixture(),
    projectId: topic.projectId,
    discussionId: topic.id,
    phase: 'recovery' as const,
    id: 'automatic',
    memberId: 'coordinator',
    parentRunId: null,
  }
  state.executions = [
    recovery,
    { ...recovery, id: 'consult', parentRunId: 'requester' },
    { ...recovery, id: 'peer', memberId: 'reviewer', parentRunId: 'requester' },
  ]
  const answer = {
    role: 'assistant' as const,
    memberId: 'coordinator',
    runId: 'automatic',
    status: 'complete' as const,
    createdAt: 2,
  }
  topic.messages = [
    { ...answer, id: 'prompt', role: 'user', memberId: null, content: 'Internal recovery prompt' },
    { ...answer, id: 'reason', kind: 'reasoning', content: 'Internal recovery reasoning' },
    { ...answer, id: 'internal', runId: 'consult', content: 'Internal escalation' },
    {
      ...answer,
      id: 'peer-output',
      runId: 'peer',
      memberId: 'reviewer',
      content: 'Internal peer advice',
    },
    { ...answer, id: 'guidance', content: 'Reconnect the provider and retry.' },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const timeline = fixture.locator('.conversation')
    await expect(timeline).toContainText('Reviewer failed')
    await expect(timeline).toContainText('Reconnect the provider and retry.')
    await expect(timeline).not.toContainText('Internal')
    await captureStep(fixture, '04-recovery.png')
  } finally {
    await fixture.close()
  }
})

test('team initials flag only requests for attention while the roster shows active work', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const { id: discussionId, projectId } = state.discussions[0]!
  const target = { projectId, discussionId, memberId: 'coordinator', runId: 'responding' }
  state.agentRuns = [{ ...target, phase: 'discussion', owner: 'user' }]
  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'light')
    const face = fixture.locator('.team-face[title="Coordinator"]')
    const marker = () => face.evaluate((el) => getComputedStyle(el, '::after').content)
    await expect.poll(marker).toBe('none')
    await captureStep(fixture, '01-team-running.png')
    await fixture.locator('.project-team-trigger').click()
    await expect(fixture.getByRole('tab', { name: 'Coordinator', exact: true })).toContainText(
      'Responding',
    )
    await captureStep(fixture, '02-team-roster.png')
    await fixture.keyboard.press('Escape')
    await setAppearance(fixture, 'dark')
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    current.approvals = [feedbackApproval('clarify', { ...target, kind: 'question' })]
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await expect.poll(marker).toBe('""')
    await captureStep(fixture, '03-team-waiting.png')
  } finally {
    await fixture.close()
  }
})

test('a different responder can be stopped beside disabled Send without changing the draft recipient', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Set up the cohort Agent Team'
  state.projects[0]!.team.members.find((m) => m.id === 'reviewer')!.name = 'Desktop UI'
  const target = {
    projectId: topic.projectId,
    discussionId: topic.id,
    memberId: 'reviewer',
    runId: 'desktop-ui',
  }
  state.agentRuns = [{ ...target, phase: 'discussion', owner: 'user' }]
  state.approvals = [
    feedbackApproval('clarify', {
      ...target,
      kind: 'question',
      allowFreeform: true,
      title: '还有什么问题？请描述一下具体情况。',
      detail: 'Which part of the interface should change?',
    }),
  ]
  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'light')
    const actions = fixture.locator('.composer-actions')
    const stop = actions.getByRole('button', { name: 'Choose response to stop (1)' })
    await expect(stop).toHaveText('')
    await expect(stop).toHaveAttribute('aria-expanded', 'false')
    const send = actions.getByRole('button', { name: 'Send message' })
    await expect(send).toBeDisabled()
    await expect(stop).toBeEnabled()
    await expect(fixture.locator('.composer-recipient')).toHaveCount(0)
    await expect(stop).toBeInViewport()
    await captureStep(fixture, '01-stop-light.png')
    await setAppearance(fixture, 'dark')
    await fixture.setViewportSize({ width: 840, height: 720 })
    await fixture.getByRole('textbox', { name: 'Message', exact: true }).fill('Review the layout.')
    await expect(send).toBeEnabled()
    await expect(stop).toBeInViewport()
    await stop.click()
    await expect(fixture.locator('.stop-targets button')).toHaveCount(1)
    const desktopUI = fixture.getByRole('button', { name: 'Stop Desktop UI' })
    await expect(desktopUI).toBeVisible()
    await captureStep(fixture, '02-stop-dark.png')
    await desktopUI.click()
    const commands = await fixture.evaluate(
      () => Reflect.get(window.cohort, 'commands')() as { type: string }[],
    )
    expect(commands.filter((c) => c.type === 'send' || c.type === 'stop-discussion')).toEqual([
      { type: 'stop-discussion', discussionId: topic.id, memberId: 'reviewer' },
    ])
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
      'Review the layout.',
    )
  } finally {
    await fixture.close()
  }
})

test('parallel responses stop only the named member, never a delegated run', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const { id: discussionId, projectId } = state.discussions[0]!
  state.agentRuns = ['reviewer', 'coordinator', 'implementer'].map((memberId) => ({
    discussionId,
    projectId,
    memberId,
    runId: `run-${memberId}`,
    phase: memberId === 'implementer' ? 'delegation' : 'discussion',
    owner: memberId === 'implementer' ? 'coordinator' : 'user',
  }))
  const fixture = await fixtureWindow(state)
  try {
    const trigger = fixture.getByRole('button', { name: 'Choose response to stop (2)' })
    await trigger.press('Enter')
    await expect(fixture.locator('.stop-targets button')).toHaveCount(2)
    await fixture.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
    await trigger.click()
    await expect(fixture.getByRole('button', { name: 'Stop Reviewer' })).toBeVisible()
    await captureStep(fixture, '03-stop-targets.png')
    await fixture.getByRole('button', { name: 'Stop Coordinator' }).click()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toContainEqual({
      type: 'stop-discussion',
      discussionId,
      memberId: 'coordinator',
    })
  } finally {
    await fixture.close()
  }
})

test('busy Coordinator accepts additional instructions while retaining a separate Stop control', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  source.team.members = source.team.members.filter((member) => member.id === 'coordinator')
  const discussion = state.discussions[0]!
  discussion.status = 'running'
  discussion.messages = [
    {
      id: 'progress',
      role: 'assistant',
      memberId: 'coordinator',
      content: 'Investigating the requested change.',
      createdAt: 1,
      status: 'complete',
    },
  ]
  state.agentRuns = [
    {
      projectId: source.id,
      discussionId: discussion.id,
      memberId: 'coordinator',
      runId: 'active-run',
      owner: 'user',
      phase: 'discussion',
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await fixture
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Also handle an empty value.')
    await expect(fixture.getByRole('button', { name: 'Stop response', exact: true })).toBeVisible()
    await expect(fixture.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(true))
    await fixture.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(fixture.locator('article[data-sending]')).toContainText('Sending…')
    await expect(fixture.getByRole('button', { name: 'Stop response', exact: true })).toBeEnabled()
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(false))
    await expect(fixture.locator('.conversation .message-status')).toHaveText('Queued')
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(current.agentRuns).toHaveLength(1)
    expect(current.discussions[0]!.messages.at(-1)).toMatchObject({
      content: 'Also handle an empty value.',
      queued: true,
    })
    await expect(fixture.locator('.conversation')).toContainText('Queued')
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('')
    const stop = fixture.getByRole('button', { name: 'Stop response', exact: true })
    await captureStep(fixture, '04-stop-direct.png')
    await stop.click()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toContainEqual({
      type: 'stop-discussion',
      discussionId: discussion.id,
      memberId: 'coordinator',
    })
  } finally {
    await fixture.close()
  }
})

test('Team tool summaries keep technical IDs in expanded details', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Set up the review team'
  topic.messages = []
  state.activities = ['app/add_agent_from_library', 'update_agent', 'app/propose_plugin_setup'].map(
    (label, index) => ({
      id: `team-tool-${index}`,
      projectId: topic.projectId,
      discussionId: topic.id,
      runId: null,
      memberId: topic.memberId,
      kind: index === 1 ? undefined : 'tool',
      label,
      detail: '',
      status: 'complete',
      createdAt: index + 1,
    }),
  )
  const fixture = await fixtureWindow(state)
  try {
    await fixture.setViewportSize({ width: 1120, height: 720 })
    await setAppearance(fixture, 'light')
    const rows = fixture.locator('.tool-activity-entry')
    await expect(rows.locator('summary')).toHaveText([
      'Add Agent from library',
      'Update Agent',
      'Propose plugin setup',
    ])
    await captureStep(fixture, '01-team-tools-light.png')
    await fixture.setViewportSize({ width: 800, height: 720 })
    await setAppearance(fixture, 'dark')
    await rows.first().locator('summary').press('Enter')
    await expect(rows.first().locator('.activity-tool-identity code')).toHaveText(
      'app/add_agent_from_library',
    )
    await captureStep(fixture, '02-team-tool-details-dark.png')
  } finally {
    await fixture.close()
  }
})

test('peer advice shows a readable action and exposes a busy result in details', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.memberId = 'implementer'
  topic.title = 'Check the retry policy'
  topic.messages = []
  state.activities = [
    {
      id: 'peer-help',
      projectId: topic.projectId,
      discussionId: topic.id,
      runId: null,
      memberId: topic.memberId,
      kind: 'tool',
      label: 'app/ask_peer',
      detail: '',
      toolArguments: JSON.stringify({ memberId: 'reviewer', question: 'Is retrying safe?' }),
      toolResult: JSON.stringify({ status: 'busy', memberId: 'reviewer' }),
      status: 'complete',
      createdAt: 1,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'light')
    const request = fixture.locator('.peer-request')
    await expect(request.locator(':scope > summary')).toContainText('Implementer → Reviewer')
    await expect(request.locator(':scope > summary')).toContainText('Busy · not queued')
    await captureStep(fixture, '01-peer-help.png')
    await request.locator(':scope > summary').click()
    const row = request.locator('.tool-activity-entry')
    await expect(row.locator('summary')).toContainText('Ask teammate')
    await row.locator('summary').click()
    await expect(row).toContainText('busy')
    await setAppearance(fixture, 'dark')
    await captureStep(fixture, '02-peer-busy.png')
  } finally {
    await fixture.close()
  }
})

test('conversation tool details track a call from arguments to result', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Review project configuration'
  topic.messages = [
    {
      id: 'tool-detail-request',
      role: 'user',
      memberId: null,
      recipientId: 'coordinator',
      content: 'Read the project configuration and run the unit checks.',
      createdAt: 1,
      sequence: 1,
      status: 'complete',
    },
  ]
  const activity = {
    projectId: topic.projectId,
    discussionId: topic.id,
    runId: null,
    memberId: 'coordinator',
    kind: 'tool' as const,
    createdAt: 2,
  }
  const readArguments = JSON.stringify({ path: 'package.json' }, null, 2)
  const readResult = JSON.stringify({ name: 'sample-project', private: true }, null, 2)
  const checkArguments = JSON.stringify({ command: 'npm test' }, null, 2)
  state.activities = [
    {
      ...activity,
      id: 'tool-detail-read',
      label: 'filesystem/read_text_file',
      detail: '',
      toolArguments: readArguments,
      toolResult: readResult,
      status: 'complete',
      sequence: 2,
    },
    {
      ...activity,
      id: 'tool-detail-check',
      label: 'builtin/shell',
      detail: '',
      toolArguments: checkArguments,
      status: 'running',
      sequence: 3,
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const read = fixture.locator('[data-timeline-id="tool-detail-read"]')
    const check = fixture.locator('[data-timeline-id="tool-detail-check"]')
    await read.locator('summary').click()
    await check.locator('summary').press('Enter')
    await expect(read.locator('summary')).toContainText('package.json')
    await expect(read.locator('dt')).toHaveText(['Tool', 'Arguments', 'Result'])
    await expect(read.locator('pre')).toHaveText([readArguments, readResult])
    await expect(read.locator('summary .lucide-file-text')).toBeVisible()
    await expect(check.locator('dt')).toHaveText(['Tool', 'Arguments'])
    await expect(check.locator('pre')).toHaveText(checkArguments)
    await expect(check.locator('.tool-activity-status')).toHaveText('Running')
    await fixture.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(check.locator('.activity-spinner')).toHaveCSS('animation-name', 'activity-spin')
    for (const { theme, width } of [
      { theme: 'light', width: 1120 },
      { theme: 'dark', width: 800 },
    ] as const) {
      await fixture.setViewportSize({ width, height: 720 })
      await fixture.emulateMedia({ colorScheme: theme })
      await expect(fixture.locator('html')).toHaveAttribute('data-theme', theme)
      await expect
        .poll(() =>
          fixture
            .locator('.conversation-scroll')
            .evaluate((element) => element.scrollWidth <= element.clientWidth),
        )
        .toBe(true)
      await test.info().attach(`tool-call-details-${theme}`, {
        body: await fixture.screenshot({
          path: test.info().outputPath(`tool-call-details-${theme}.png`),
        }),
        contentType: 'image/png',
      })
    }
    await fixture.emulateMedia({ reducedMotion: 'reduce' })
    await expect(check.locator('.activity-spinner')).toHaveCSS('animation-name', 'none')
    const updated = structuredClone(state)
    const checkResult = 'Unit checks passed (8 tests).'
    Object.assign(updated.activities[1]!, { status: 'complete', toolResult: checkResult })
    await fixture.evaluate(
      (snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot),
      updated,
    )
    await expect(check).toHaveAttribute('open', '')
    await expect(check.locator('dt')).toHaveText(['Tool', 'Arguments', 'Result'])
    await expect(check.locator('pre')).toHaveText([checkArguments, checkResult])
    await expect(check.locator('pre').last()).toBeVisible()
    await expect(check.locator('.activity-spinner')).toHaveCount(0)
    await expect(check.locator('summary .lucide-terminal')).toBeVisible()
    await expect(check.locator('summary')).toHaveAccessibleDescription('Tool completed')
  } finally {
    await fixture.close()
  }
})

test('timeline interleaves streamed messages, reasoning and every tool activity in event order', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  const timestamp = Date.now() - 1000
  const output = {
    role: 'assistant' as const,
    memberId: 'coordinator',
    recipientId: 'coordinator',
    createdAt: timestamp,
    status: 'complete' as const,
  }
  topic.messages = [
    { ...output, id: 'timeline-answer', content: 'Final answer after the tools.', sequence: 16 },
    {
      ...output,
      id: 'timeline-follow-up',
      role: 'user',
      memberId: null,
      content: 'Follow-up question',
      createdAt: timestamp + 1,
      sequence: 17,
    },
    { ...output, id: 'timeline-commentary', content: 'I will inspect the source.', sequence: 3 },
    {
      ...output,
      id: 'timeline-reasoning',
      kind: 'reasoning',
      content: 'Streaming reasoning',
      status: 'streaming',
      sequence: 2,
    },
    {
      ...output,
      id: 'timeline-question',
      role: 'user',
      memberId: null,
      content: 'Initial question',
      sequence: 1,
    },
  ]
  state.activities = Array.from({ length: 12 }, (_, index) => ({
    id: `timeline-tool-${index}`,
    projectId: topic.projectId,
    discussionId: topic.id,
    runId: null,
    memberId: 'coordinator',
    label: `view ${index}`,
    detail: `Read feature-${index}.ts`,
    status: 'running' as const,
    createdAt: timestamp,
    sequence: 4 + index,
  })).reverse()
  state.activities.push(
    {
      ...state.activities[0]!,
      id: 'other-agent-tool',
      sequence: 18,
      memberId: 'reviewer',
      label: 'Reviewer inspection',
    },
    {
      ...state.activities[0]!,
      id: 'other-topic-tool',
      discussionId: state.discussions[1]!.id,
      label: 'Unrelated topic tool',
    },
    {
      ...state.activities[0]!,
      id: 'other-project-tool',
      projectId: state.projects[1]!.id,
      label: 'Unrelated project tool',
    },
  )
  const expected = [
    'timeline-question',
    'timeline-reasoning',
    'timeline-commentary',
    ...Array.from({ length: 12 }, (_, index) => `timeline-tool-${index}`),
    'timeline-answer',
    'other-agent-tool',
    'timeline-follow-up',
  ]
  const fixture = await fixtureWindow(state)
  try {
    const timeline = fixture.locator('.conversation')
    const ids = () =>
      timeline
        .locator('[data-timeline-id]')
        .evaluateAll((entries) => entries.map((entry) => entry.getAttribute('data-timeline-id')))
    await expect.poll(ids).toEqual(expected)
    await expect(timeline.locator('.activity-entry')).toHaveCount(13)
    await expect(timeline.locator('[data-timeline-id=other-agent-tool]')).toHaveCount(1)
    await expect(timeline).not.toContainText('Unrelated topic tool')
    await expect(timeline).not.toContainText('Unrelated project tool')
    await expect(timeline.locator('time')).toHaveCount(0)
    const reasoning = timeline.locator('[data-timeline-id="timeline-reasoning"]')
    await expect(reasoning).toHaveAttribute('open', '')
    await expect(reasoning.locator('.markdown')).toHaveText('Streaming reasoning')
    const tool = timeline.locator('[data-timeline-id="timeline-tool-0"]')
    await tool.click({ button: 'right' })
    await expect(tool.locator('time')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    await fixture.keyboard.press('Escape')
    await expect(timeline.locator('time')).toHaveCount(0)
    await tool.locator('summary').click()
    await expect(tool.locator('pre')).toBeVisible()
    await reasoning.locator('summary').click()
    await expect(reasoning).not.toHaveAttribute('open')
    const scrollArea = fixture.locator('.conversation-scroll')
    await scrollArea.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect.poll(() => scrollArea.evaluate((element) => element.scrollTop)).toBe(0)
    await expect(fixture.locator('.conversation-updates')).toContainText('Reading earlier messages')
    const updated = structuredClone(state)
    updated.discussions[0]!.messages.find((item) => item.id === 'timeline-reasoning')!.content =
      'Completed reasoning from the SDK.'
    updated.discussions[0]!.messages.find((item) => item.id === 'timeline-reasoning')!.status =
      'complete'
    updated.activities.find((item) => item.id === 'timeline-tool-0')!.status = 'complete'
    await fixture.evaluate(
      (snapshot) => Reflect.get(window.cohort, 'setSnapshot')(snapshot),
      updated,
    )
    await expect(tool).toHaveClass(/complete/)
    await expect(tool).toHaveAttribute('open', '')
    await expect(reasoning).not.toHaveAttribute('open')
    await expect.poll(ids).toEqual(expected)
    await expect.poll(() => scrollArea.evaluate((element) => element.scrollTop)).toBe(0)
    await reasoning.locator('summary').click()
    await expect(reasoning.locator('.markdown')).toHaveText('Completed reasoning from the SDK.')
    await expect(timeline).not.toContainText('Thinking...')
    await test.info().attach('conversation-timeline', {
      body: await fixture.screenshot({ path: test.info().outputPath('conversation-timeline.png') }),
      contentType: 'image/png',
    })
    await fixture.getByRole('textbox', { name: 'Message', exact: true }).fill('@rev')
    await fixture.getByRole('option', { name: /^Reviewer/ }).click()
    await expect(fixture.locator('.composer-recipient')).toHaveText('@Reviewer')
    await expect.poll(ids).toEqual(expected)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  } finally {
    await fixture.close()
  }
})
