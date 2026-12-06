import { expect, test } from '@playwright/test'
import { openSettings } from '../support/settings'
import { selectRecentProject } from '../support/project-navigation'
import { type Approval, type WorkspaceCommand } from '../../src/shared/contracts'
import {
  application,
  page,
  fixtureDiscussion,
  interactionState,
  fixtureWindow,
  waitForMinimumViewport,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('client interactions: Team drafts retain JSON, project ownership and late-save state', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  state.connection.models = [{ id: 'fixture-model', name: 'Fixture model' }]
  const source = state.projects[0]!
  const other = state.projects[1]!
  const fixture = await fixtureWindow(state)
  try {
    const openTeam = () => openSettings(fixture, 'repository')
    const team = fixture.locator('.team-panel')
    const name = team.getByRole('textbox', { name: 'Name', exact: true })
    await openTeam()
    await name.fill('Retained UX Coordinator draft')
    await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await fixture.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    await openTeam()
    await expect(name).toHaveValue('Retained UX Coordinator draft')
    await expect(team).toContainText('Unsaved Team changes')
    await team.getByRole('button', { name: 'Edit JSON', exact: true }).click()
    const json = team.getByRole('textbox', { name: 'Team Definition JSON', exact: true })
    const validConfiguration = await json.inputValue()
    await json.fill(`${validConfiguration} invalid`)
    await fixture.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await fixture.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await openTeam()
    await expect(json).toHaveValue(`${validConfiguration} invalid`)
    await team.getByRole('button', { name: 'Use visual editor', exact: true }).click()
    await expect(json).toHaveValue(`${validConfiguration} invalid`)
    await expect(team.getByRole('alert')).toBeVisible()
    await selectRecentProject(fixture, other.id)
    await openTeam()
    await name.fill('Independent other Coordinator draft')
    await selectRecentProject(fixture, source.id)
    await openTeam()
    await expect(json).toHaveValue(`${validConfiguration} invalid`)
    await json.fill(validConfiguration)
    await team.getByRole('button', { name: 'Use visual editor', exact: true }).click()
    await expect(name).toHaveValue('Retained UX Coordinator draft')
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(true))
    await team.getByRole('button', { name: 'Save Team', exact: true }).click()
    await expect(name).toBeDisabled()
    await selectRecentProject(fixture, other.id)
    await openTeam()
    await expect(name).toHaveValue('Independent other Coordinator draft')
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSaveBlocked')(false))
    await expect
      .poll(() =>
        fixture.evaluate(
          async (id) =>
            (await window.cohort.bootstrap()).projects.find((item) => item.id === id)!.team
              .members[0]!.name,
          source.id,
        ),
      )
      .toBe('Retained UX Coordinator draft')
    await expect(name).toHaveValue('Independent other Coordinator draft')
    await selectRecentProject(fixture, source.id)
    await openTeam()
    await expect(team).not.toContainText('Unsaved Team changes')
    await name.fill('Keep local Team edits')
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    current.projects[0]!.team.members[0]!.name = 'Externally updated Coordinator'
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await expect(name).toHaveValue('Keep local Team edits')
    await expect(team).toContainText('Saved Team changed elsewhere')
    await expect(team.getByRole('button', { name: 'Save Team', exact: true })).toBeDisabled()
    await team.getByRole('button', { name: 'Discard Team changes', exact: true }).click()
    await expect(name).toHaveValue('Externally updated Coordinator')
    await expect(team.getByRole('button', { name: 'Save Team', exact: true })).toBeEnabled()
  } finally {
    await fixture.close()
  }
})

test('client interactions: scoped tool approvals send explicit consent and keep questions separate', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const project = state.projects[0]!
  const discussion = state.discussions[0]!
  const tool: NonNullable<Approval['tool']> = {
    toolId: 'builtin/shell',
    identity: 'fixture-shell-identity',
    scopes: ['once', 'discussion', 'project'],
    defaultScope: 'discussion',
  }
  const permission: Approval = {
    id: 'tool-scope-once',
    projectId: project.id,
    discussionId: discussion.id,
    runId: null,
    memberId: discussion.memberId,
    kind: 'permission',
    title: 'Run builtin/shell',
    detail: 'Synthetic Shell approval. Broader grants allow any arguments.',
    choices: [],
    allowFreeform: false,
    tool,
  }
  state.approvals = [
    permission,
    { ...permission, id: 'tool-scope-discussion', tool: { ...tool, defaultScope: 'once' } },
    { ...permission, id: 'tool-scope-project', tool: { ...tool, defaultScope: 'once' } },
    {
      ...permission,
      id: 'tool-scope-question',
      kind: 'question',
      title: 'Choose a destination',
      choices: ['source'],
      tool: undefined,
    },
    { ...permission, id: 'tool-scope-workflow', title: 'Change the Team', tool: undefined },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    const scope = fixture.getByRole('combobox', { name: 'Tool approval scope', exact: true })
    await expect(scope).toHaveValue('discussion')
    await expect(
      fixture.getByRole('button', { name: 'Allow in this discussion', exact: true }),
    ).toBeVisible()
    await scope.selectOption('once')
    await fixture.getByRole('button', { name: 'Next approval', exact: true }).click()
    await expect(scope).toHaveValue('once')
    await scope.selectOption('project')
    await fixture.getByRole('button', { name: 'Previous approval', exact: true }).click()
    await expect(scope).toHaveValue('once')
    await fixture.getByRole('button', { name: 'Allow once', exact: true }).click()
    await expect(scope).toHaveValue('project')
    await scope.selectOption('discussion')
    await fixture.getByRole('button', { name: 'Allow in this discussion', exact: true }).click()
    await expect(scope).toHaveValue('once')
    await scope.selectOption('project')
    const always = fixture.getByRole('button', {
      name: 'Always allow in this project',
      exact: true,
    })
    await expect(always).toBeInViewport()
    await expect
      .poll(() => fixture.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBe(0)
    await fixture.screenshot({ path: test.info().outputPath('scoped-tool-approval.png') })
    await always.click()
    await expect(scope).toHaveCount(0)
    await fixture
      .getByRole('combobox', { name: 'Answer Choose a destination' })
      .selectOption('source')
    await fixture.getByRole('button', { name: 'Answer', exact: true }).click()
    await expect(scope).toHaveCount(0)
    await fixture.getByRole('button', { name: 'Allow once', exact: true }).click()
    await expect(
      fixture.getByRole('region', { name: 'Pending approvals', exact: true }),
    ).toHaveCount(0)
    const commands = await fixture.evaluate(
      () => Reflect.get(window.cohort, 'commands')() as WorkspaceCommand[],
    )
    expect(commands.filter((command) => command.type === 'respond')).toEqual([
      { type: 'respond', approvalId: 'tool-scope-once', approved: true, answer: '', scope: 'once' },
      {
        type: 'respond',
        approvalId: 'tool-scope-discussion',
        approved: true,
        answer: '',
        scope: 'discussion',
      },
      {
        type: 'respond',
        approvalId: 'tool-scope-project',
        approved: true,
        answer: '',
        scope: 'project',
      },
      { type: 'respond', approvalId: 'tool-scope-question', approved: true, answer: 'source' },
      { type: 'respond', approvalId: 'tool-scope-workflow', approved: true, answer: '' },
    ])
  } finally {
    await fixture.close()
  }
})

test('connection errors stay concise, expose details and allow retry after a rejected snapshot', async () => {
  const state = await page.evaluate(() => window.cohort.bootstrap())
  state.modelConnections = undefined
  const project = state.projects[0]!
  state.discussions = [
    fixtureDiscussion(
      project.id,
      project.team.members.find((item) => item.role === 'coordinator')!.id,
    ),
  ]
  state.connection = { status: 'disconnected', authenticated: false, error: null, models: [] }
  const detail = JSON.stringify(
    Array.from({ length: 15 }, (_, index) => ({
      code: 'invalid_value',
      path: ['connection', 'models', index, 'supportedReasoningEfforts', 0],
      message: 'Unexpected future capability',
    })),
    null,
    2,
  )
  state.connection = { status: 'error', authenticated: false, error: detail, models: [] }
  const fixture = await fixtureWindow(state)
  try {
    await expect(
      fixture.getByText('Local histories / explicit permissions', { exact: true }),
    ).toHaveCount(0)
    const settingsButton = fixture
      .locator('.sidebar-footer')
      .getByRole('button', { name: 'Settings', exact: true })
    await expect(settingsButton).toBeVisible()
    await expect(settingsButton).toBeEnabled()
    const banner = fixture.locator('.error-banner')
    await expect(banner.locator('.error-content > span')).toHaveText(
      'Copilot could not connect. Open the error details and retry.',
    )
    await expect(banner.locator('pre')).not.toBeVisible()
    await expect(settingsButton).toBeEnabled()
    expect(await banner.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(
      120,
    )
    await banner.getByText('Error details', { exact: true }).click()
    await expect(banner.locator('pre')).toHaveText(detail)
    await expect(banner.locator('pre')).toBeVisible()
    await banner.getByRole('button', { name: 'Retry Copilot connection', exact: true }).click()
    await expect
      .poll(async () => (await fixture.evaluate(() => window.cohort.bootstrap())).connection)
      .toMatchObject({ status: 'ready', authenticated: true })
    await expect(banner).toHaveCount(0)
    await fixture
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Connection recovered')
    await expect(fixture.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    current.connection = { status: 'error', authenticated: false, error: detail, models: [] }
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await expect(banner.locator('.error-content > span')).not.toContainText('invalid_value')
    await banner.getByRole('button', { name: 'Retry Copilot connection', exact: true }).click()
    await expect(banner).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})
