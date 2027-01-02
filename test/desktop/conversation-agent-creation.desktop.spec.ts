import { chooseRecipient, openRoster } from '../support/settings'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
  agentCreationSchema,
  type AddLibraryAgentInput,
  type CreateAgentInput,
} from '../../src/shared/agent-setup'
import { mcpPluginSchema } from '../../src/shared/plugin-library'
import { codexResponse, codexServer, type CodexResponseItem } from '../support/codex-server'
import { feedbackState } from '../support/feedback'
import { test } from '../support/feedback-test'
import { openAgentSettings, setAppearance } from '../support/settings'

test('Coordinator creation leaves a compact receipt and opens the Agent only on request', async ({
  application,
  directory,
}, info) => {
  type Action = CreateAgentInput | AddLibraryAgentInput | { memberId: string }
  let nextAgent: Action | undefined
  const model = await codexServer((request, count): CodexResponseItem[] => {
    if (!nextAgent) return [codexResponse('Agent setup is complete.')]
    const agent = nextAgent
    const toolName =
      'memberId' in agent
        ? '_propose_agent_template'
        : 'templateId' in agent
          ? '_add_agent_from_library'
          : '_create_agent'
    const tool = request.tools.find(({ name }) => name?.endsWith(toolName))?.name
    if (!tool) throw new Error(`Coordinator tool missing: ${toolName}`)
    nextAgent = undefined
    return [
      {
        type: 'function_call',
        id: `item-${count}`,
        call_id: `call-${count}`,
        name: tool,
        arguments: JSON.stringify(
          'memberId' in agent ? agent : { agent, reason: 'Create the requested teammate.' },
        ),
      },
    ]
  })

  try {
    const projectRoot = join(directory, 'Release workspace')
    const skillRoot = join(directory, 'release-review')
    await mkdir(projectRoot)
    await mkdir(skillRoot)
    await writeFile(join(projectRoot, 'CHANGELOG.md'), '# Release 2.4\n')
    await writeFile(
      join(skillRoot, 'SKILL.md'),
      '---\nname: release-review\ndescription: Check release notes and verification.\n---\nLook for missing release checks.\n',
    )
    const page = await application.firstWindow()
    await application.evaluate(({ BrowserWindow, dialog }, root) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
      Reflect.set(globalThis, 'originalAgentCreationDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    }, projectRoot)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'originalAgentCreationDialog')
        Reflect.deleteProperty(globalThis, 'originalAgentCreationDialog')
      })
    }

    const tracker = mcpPluginSchema.parse({
      id: 'release-issue-tracker',
      name: 'Issue tracker',
      type: 'mcp',
      enabled: true,
      transport: 'http',
      url: 'https://tracker.example.invalid/mcp',
      headerEnvironment: { Authorization: 'COHORT_TEST_CREATION_MISSING_AUTH' },
    })
    const { projectId, skill } = await page.evaluate(
      async ({ baseUrl, skillRoot, tracker }) => {
        const { projects } = await window.cohort.bootstrap()
        const project = projects[0]!
        const preview = await window.cohort.previewSkills({ type: 'local', value: skillRoot })
        const imported = await window.cohort.command({
          type: 'import-skills',
          previewId: preview.id,
          selected: [preview.skills[0]!.id],
        })
        await window.cohort.command({
          type: 'add-mcp-plugins',
          plugins: [{ plugin: tracker, credentials: {} }],
        })
        const { profile } = await window.cohort.saveProvider({
          name: 'Release Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl,
            apiKeyEnv: 'DEMO_MODEL_KEY',
          },
          environment: [{ name: 'DEMO_MODEL_KEY', value: 'synthetic-only' }],
        })
        await window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: profile.id },
              model: 'gpt-5.3-codex',
            },
            tools: { builtins: [], permissions: {} },
          },
        })
        return { projectId: project.id, skill: imported.settings!.global.plugins[0]!.plugin }
      },
      { baseUrl: model.url, skillRoot, tracker },
    )

    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const initial = await snapshot()
    const starters = initial.settings!.global.agentTemplates
    const discussionId = initial.discussions.find((item) => item.projectId === projectId)!.id
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId,
          title: 'Release review setup',
        }),
      discussionId,
    )
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const send = async (agent: Action, text: string) => {
      nextAgent = agent
      await composer.fill(text)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
    }
    const idle = async () => {
      await expect
        .poll(async () => (await snapshot()).discussions.find(({ id }) => id === discussionId))
        .toMatchObject({ status: 'idle', error: null })
    }
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
    const coordinator = page.locator('.composer-message').getByText('Send to Coordinator')
    const reviewer = {
      name: 'PR Reviewer',
      prompt:
        'Review pull requests for correctness and regression risk. Return actionable findings.',
    }

    await setAppearance(page, 'dark')
    await send(reviewer, 'Create a Reviewer to review pull requests.')
    const receipt = page.getByRole('region', { name: reviewer.name, exact: true })
    const reviewerTab = page.getByRole('tab', { name: reviewer.name, exact: true })
    await expect(receipt.getByText('No Skills or MCP assigned')).toBeVisible()
    await expect(
      receipt.getByRole('button', { name: `Configure Agent: ${reviewer.name}`, exact: true }),
    ).toBeVisible()
    await expect(receipt.getByRole('heading', { name: 'Instructions', exact: true })).toBeHidden()
    await idle()
    await expect(coordinator).toBeVisible()
    await expect(page.getByRole('button', { name: 'Project Team (2)' })).toBeVisible()
    const beforeOpen = await snapshot()
    expect(beforeOpen.approvals).toEqual([])
    expect(beforeOpen.settings!.global.agentTemplates).toEqual(starters)
    expect(beforeOpen.executions.map(({ memberId }) => memberId)).toEqual(['coordinator'])
    await capture('01-agent-created-dark.png')

    await composer.fill('Draft to keep in the Coordinator chat.')
    await receipt.getByRole('button', { name: `Open Agent: ${reviewer.name}` }).press('Enter')
    await expect(page.locator('.composer-recipient')).toHaveText('@PR Reviewer')
    await expect(composer).toHaveValue('Draft to keep in the Coordinator chat.')
    await expect(composer).toBeFocused()
    expect((await snapshot()).executions).toEqual(beforeOpen.executions)
    await capture('02-agent-opened.png')
    await chooseRecipient(page, 'Coordinator')
    await expect(composer).toHaveValue('Draft to keep in the Coordinator chat.')

    const releaseAgent = {
      name: 'Release Reviewer',
      prompt: 'Review every release for regressions and missing verification.',
      plugins: [skill.id, tracker.id],
    }
    await setAppearance(page, 'light')
    await send(releaseAgent, 'Create a Release Reviewer with the release Skill and Issue tracker.')
    await expect(
      page.getByRole('heading', { name: 'Configure capabilities for Release Reviewer' }),
    ).toBeVisible()
    const configuredReceipt = page.getByRole('region', { name: releaseAgent.name, exact: true })
    await expect(configuredReceipt).toHaveCount(0)
    await page.getByRole('button', { name: 'Confirm setup', exact: true }).click()
    await expect(
      configuredReceipt.getByText('1 Skill and 1 MCP service (1 needed attention at creation)', {
        exact: true,
      }),
    ).toBeVisible()
    await idle()
    const configure = configuredReceipt.getByRole('button', {
      name: `Configure Agent: ${releaseAgent.name}`,
      exact: true,
    })
    await expect(configure).toBeVisible()
    await configure.click()
    await expect(page.locator('.settings-page')).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Repository/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(
      page
        .locator('.team-agent-editor')
        .getByRole('heading', { name: releaseAgent.name, exact: true }),
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-page')).toBeHidden()
    await expect(configure).toBeFocused()
    await expect(coordinator).toBeVisible()

    await page.reload()
    await expect(configuredReceipt).toBeVisible()
    const disclosure = configuredReceipt.locator('summary')
    await expect(configuredReceipt.getByText(releaseAgent.prompt, { exact: true })).toBeHidden()
    await disclosure.press('Space')
    await expect(configuredReceipt.getByText(releaseAgent.prompt, { exact: true })).toBeVisible()
    await expect(
      configuredReceipt.getByRole('list', { name: 'Skills', exact: true }).getByRole('listitem'),
    ).toHaveText([skill.name])
    await expect(
      configuredReceipt
        .getByRole('list', { name: 'MCP services', exact: true })
        .getByRole('listitem'),
    ).toHaveText(['Issue tracker Needs configuration'])
    await expect(configuredReceipt.getByText(/^\+\d+ more$/)).toHaveCount(0)
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 850),
    )
    await configuredReceipt.scrollIntoViewIfNeeded()
    await expect(configuredReceipt.getByRole('button', { name: /^Open Agent/ })).toBeInViewport()
    expect(
      await configuredReceipt.evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true)
    await capture('03-creation-details-light-narrow.png')

    const project = (await snapshot()).projects.find(({ id }) => id === projectId)!
    const reviewerId = project.team.members.find(({ name }) => name === reviewer.name)!.id
    await send({ memberId: reviewerId }, 'Save the PR Reviewer to my Agent Library.')
    const review = page.getByRole('button', { name: 'Review and save to Agent Library' })
    await expect(review).toBeVisible()
    await idle()
    await capture('04-review-request.png')
    await review.click()
    const preview = page.getByRole('dialog', { name: 'Save to Agent Library' })
    await expect(preview.getByLabel('Instructions (required)')).toHaveValue(reviewer.prompt)
    await preview.getByRole('button', { name: 'Cancel' }).click()
    expect((await snapshot()).settings!.global.agentTemplates).toEqual(starters)
    await review.click()
    await preview.getByLabel('When to use').fill('Check changes before merging.')
    await capture('05-template-preview.png')
    await preview.getByRole('button', { name: 'Save template' }).click()
    await expect(preview).toBeHidden()
    const saved = (await snapshot()).settings!.global.agentTemplates.at(-1)!
    expect(saved).toMatchObject({ ...reviewer, description: 'Check changes before merging.' })
    await page.evaluate(
      ({ project, reviewerId }) =>
        window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            members: project.team.members.filter(({ id }) => id !== reviewerId),
          },
        }),
      { project, reviewerId },
    )
    await expect(receipt.getByText('No longer on this Team', { exact: true })).toBeVisible()
    await expect(receipt.getByRole('button', { name: /^Open Agent/ })).toHaveCount(0)
    const completed = await snapshot()
    expect(completed.executions.map(({ memberId }) => memberId)).toEqual([
      'coordinator',
      'coordinator',
      'coordinator',
    ])
    expect(completed.agentRuns).toEqual([])
    expect(model.requests).toHaveLength(6)
    await expect(review).toHaveCount(0)
    await send(
      { templateId: saved.id, revision: saved.revision },
      'Add my PR Reviewer again from the library.',
    )
    await openRoster(page)
    await expect(reviewerTab).toBeVisible()
    await page.keyboard.press('Escape')
    await idle()
    const reused = await snapshot()
    expect(reused.settings!.global.agentTemplates).toEqual(
      completed.settings!.global.agentTemplates,
    )
    const copy = reused.projects.find((item) => item.id === projectId)!.team.members.at(-1)!
    expect(copy.id).not.toBe(reviewerId)
    expect(copy.prompt).toBe(reviewer.prompt)
    await capture('06-library-reused.png')
  } finally {
    await model.close()
  }
})

test('the creation receipt previews three of each capability and keeps the rest in Agent settings', async ({
  openFeedback,
}, info) => {
  const state = feedbackState()
  const project = state.projects[0]!
  const team = project.team
  const reviewer = team.members[1]!
  const skills = [
    'Release checklist',
    'Regression triage',
    'Dependency audit',
    ...Array.from({ length: 12 }, (_, index) => `Review playbook ${index + 1}`),
    'Rollout safeguards',
  ]
  const services = [
    { id: 'release-tracker', name: 'Release tracker' },
    { id: 'build-history', name: 'Build history' },
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `release-metrics-${index + 1}`,
      name: `Release metrics ${index + 1}`,
    })),
    { id: 'incident-timeline', name: 'Incident timeline' },
    { id: 'documentation-index', name: 'Documentation index' },
  ]
  team.plugins = [
    ...skills.map((name, index) => ({
      id: `release-skill-${index + 1}`,
      name,
      type: 'skill' as const,
      directory: `release-skill-${index + 1}`,
      enabled: true,
    })),
    ...services.map((service) =>
      mcpPluginSchema.parse({
        ...service,
        type: 'mcp',
        enabled: true,
        transport: 'http',
        url: `https://${service.id}.example.invalid/mcp`,
      }),
    ),
  ]
  state.pluginChecks = [
    { id: 'build-history', status: 'ready', message: 'Last check passed.', tools: [] },
    { id: 'incident-timeline', status: 'connection-failed', message: 'Check failed.', tools: [] },
    {
      id: 'documentation-index',
      status: 'missing-dependency',
      message: 'Missing dependency.',
      tools: [],
    },
  ]
  state.toolCatalog = [
    {
      id: 'build-history/read_build',
      name: 'read_build',
      provider: 'Build history',
      defaultPermission: 'ask',
      mcpPluginId: 'build-history',
    },
  ]
  reviewer.name = 'Platform Reviewer'
  reviewer.prompt = 'Review release changes, check verification gaps, and flag rollout risks.'
  reviewer.plugins = team.plugins.map(({ id }) => id)
  const discussion = state.discussions[0]!
  discussion.title = 'Release readiness'
  discussion.messages = [
    {
      id: 'request',
      memberId: null,
      recipientId: 'coordinator',
      role: 'user',
      content: 'Create a Platform Reviewer with the release Skills and MCP services.',
      status: 'complete',
      createdAt: 1,
    },
  ]
  state.activities = [
    {
      id: 'creation',
      projectId: project.id,
      discussionId: discussion.id,
      runId: null,
      memberId: 'coordinator',
      label: 'Created Agent',
      detail: reviewer.name,
      status: 'complete',
      createdAt: 2,
      agentCreation: agentCreationSchema.parse({
        memberId: reviewer.id,
        name: reviewer.name,
        instructionsPreview: reviewer.prompt,
        runtime: { providerName: 'GitHub Copilot', model: 'review-model', contextTier: 'long' },
        capabilities: team.plugins.map(({ id, name, type }) => ({
          id,
          name,
          type,
          status: state.pluginChecks!.find((check) => check.id === id)?.status ?? 'unchecked',
        })),
      }),
    },
  ]

  const page = await openFeedback(state)
  const receipt = page.getByRole('region', { name: reviewer.name, exact: true })
  const disclosure = receipt.locator('summary')
  const skillList = receipt.getByRole('list', { name: 'Skills', exact: true })
  const serviceList = receipt.getByRole('list', { name: 'MCP services', exact: true })
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
  await setAppearance(page, 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(receipt).toContainText('16 Skills and 14 MCP services')
  await expect(receipt.getByText('(2 needed attention at creation)', { exact: true })).toBeVisible()
  await expect(disclosure.locator('..')).not.toHaveAttribute('open')
  await expect(skillList).toBeHidden()
  await expect(serviceList).toBeHidden()
  await capture('01-large-creation-collapsed-dark.png')

  await disclosure.click()
  await expect(receipt.getByText('GitHub Copilot / review-model / Long context')).toBeVisible()
  await expect(skillList.getByRole('listitem')).toHaveText([
    'Release checklist',
    'Regression triage',
    'Dependency audit',
  ])
  await expect(serviceList.getByRole('listitem')).toHaveText([
    'Incident timeline Last check failed',
    'Documentation index Missing dependency',
    'Release tracker Not checked',
  ])
  await expect(receipt.getByText('+13 more', { exact: true })).toBeVisible()
  await expect(receipt.getByText('+11 more', { exact: true })).toBeVisible()
  await expect(receipt.getByText('read_build', { exact: true })).toHaveCount(0)
  await capture('02-large-creation-expanded-dark.png')

  await page.setViewportSize({ width: 900, height: 720 })
  await setAppearance(page, 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(serviceList).toBeVisible()
  await expect(receipt).toBeInViewport({ ratio: 1 })
  expect(
    await receipt.evaluate(
      (card) =>
        card.scrollWidth <= card.clientWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await capture('03-large-creation-expanded-light-narrow.png')

  await receipt.getByRole('button', { name: `Open Agent: ${reviewer.name}`, exact: true }).click()
  const settings = await openAgentSettings(page, reviewer.name, 'Skills')
  await settings.getByRole('searchbox', { name: 'Search Skills', exact: true }).fill('Rollout')
  await expect(
    settings.getByRole('checkbox', { name: 'Use Rollout safeguards', exact: true }),
  ).toBeChecked()
  await openAgentSettings(page, reviewer.name, 'Tools')
  await expect(
    settings.getByRole('checkbox', { name: 'Use Build history', exact: true }),
  ).toBeChecked()
  await settings.getByLabel('Build history: 1 tool', { exact: true }).click()
  await expect(
    settings.getByRole('checkbox', { name: 'Use tool build-history/read_build', exact: true }),
  ).toBeChecked()
  await capture('04-large-creation-current-settings.png')
})

test('Coordinator discovers connected Providers and creates a cross-Provider Agent after confirmation', async ({
  application,
  directory,
}, info) => {
  let step: 'list' | 'create' | 'done' = 'list'
  let reviewProfileId = ''
  let skillId = ''
  const primaryModel = await codexServer((request, count): CodexResponseItem[] => {
    if (step === 'list') {
      step = 'create'
      const tool = request.tools.find(({ name }) =>
        name?.endsWith('_list_agent_capabilities'),
      )?.name
      if (!tool) throw new Error('Coordinator list_agent_capabilities tool not found.')
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: tool,
          arguments: JSON.stringify({}),
        },
      ]
    }
    if (step === 'create') {
      const toolOutput = JSON.stringify(request.input)
      if (!toolOutput.includes('Review Model') || !toolOutput.includes('review-model-v1'))
        throw new Error(`Expected connected Review Model catalogue in tool output: ${toolOutput}`)
      step = 'done'
      const tool = request.tools.find(({ name }) => name?.endsWith('_create_agent'))?.name
      if (!tool) throw new Error('Coordinator create_agent tool not found.')
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: tool,
          arguments: JSON.stringify({
            reason: 'Create an independent cross-model reviewer on Review Model.',
            agent: {
              name: 'Cross-Model Reviewer',
              prompt:
                'Independently inspect pull requests on a second model and report concrete regression risks.',
              provider: { type: 'profile', id: reviewProfileId },
              model: 'review-model-v1',
              plugins: [skillId],
            },
          }),
        },
      ]
    }
    return [codexResponse('Created Cross-Model Reviewer on Review Model.')]
  })
  const reviewModel = await codexServer(undefined, [
    { id: 'review-model-v1', name: 'Review Model V1' },
  ])

  try {
    const projectRoot = join(directory, 'Cross-model workspace')
    const skillRoot = join(directory, 'cross-review-skill')
    await mkdir(projectRoot)
    await mkdir(skillRoot)
    await writeFile(join(projectRoot, 'README.md'), '# Cross-model review demo\n')
    await writeFile(
      join(skillRoot, 'SKILL.md'),
      '---\nname: cross-review\ndescription: Cross-model PR review checklist.\n---\nCheck regressions.\n',
    )
    const page = await application.firstWindow()
    await application.evaluate(({ BrowserWindow, dialog }, root) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
      Reflect.set(globalThis, 'originalCrossProviderDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    }, projectRoot)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'originalCrossProviderDialog')
        Reflect.deleteProperty(globalThis, 'originalCrossProviderDialog')
      })
    }

    const setup = await page.evaluate(
      async ({ primaryUrl, reviewUrl, skillRoot }) => {
        const { projects } = await window.cohort.bootstrap()
        const project = projects[0]!
        const preview = await window.cohort.previewSkills({ type: 'local', value: skillRoot })
        const imported = await window.cohort.command({
          type: 'import-skills',
          previewId: preview.id,
          selected: [preview.skills[0]!.id],
        })
        const primary = await window.cohort.saveProvider({
          name: 'Release Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl: primaryUrl,
            apiKeyEnv: 'PRIMARY_MODEL_KEY',
          },
          environment: [{ name: 'PRIMARY_MODEL_KEY', value: 'synthetic-primary' }],
        })
        const review = await window.cohort.saveProvider({
          name: 'Review Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl: reviewUrl,
            apiKeyEnv: 'REVIEW_MODEL_KEY',
          },
          environment: [{ name: 'REVIEW_MODEL_KEY', value: 'synthetic-review' }],
        })
        await window.cohort.listProviderModels({ type: 'profile', id: review.profile.id })
        await window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: primary.profile.id },
              model: 'gpt-5.3-codex',
            },
            tools: { builtins: [], permissions: {} },
          },
        })
        return {
          projectId: project.id,
          reviewProfileId: review.profile.id,
          skillId: imported.settings!.global.plugins[0]!.plugin.id,
        }
      },
      { primaryUrl: primaryModel.url, reviewUrl: reviewModel.url, skillRoot },
    )
    reviewProfileId = setup.reviewProfileId
    skillId = setup.skillId

    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const discussionId = (await snapshot()).discussions.find(
      (item) => item.projectId === setup.projectId,
    )!.id
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId,
          title: 'Cross-model team setup',
        }),
      discussionId,
    )
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })

    await setAppearance(page, 'dark')
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill(
        'Inspect connected Providers and create a Cross-Model Reviewer on Review Model with the cross-review Skill.',
      )
    await page.getByRole('button', { name: 'Send message', exact: true }).click()

    await expect(
      page.getByRole('heading', {
        name: 'Configure Provider and capabilities for Cross-Model Reviewer',
      }),
    ).toBeVisible()
    await expect(page.locator('.approval-card')).toContainText('Review Model / review-model-v1')
    await capture('01-cross-provider-approval-dark.png')

    await page.getByRole('button', { name: 'Confirm setup', exact: true }).click()
    const receipt = page.getByRole('region', { name: 'Cross-Model Reviewer', exact: true })
    await expect(receipt.getByText('1 Skill and 0 MCP services')).toBeVisible()
    await expect(receipt.getByText('Review Model / review-model-v1')).toBeVisible()
    await expect
      .poll(async () => (await snapshot()).discussions.find(({ id }) => id === discussionId))
      .toMatchObject({ status: 'idle', error: null })
    await capture('02-cross-provider-created-dark.png')

    await setAppearance(page, 'light')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 850),
    )
    await receipt.locator('summary').click()
    await expect(
      receipt.getByRole('list', { name: 'Skills', exact: true }).getByRole('listitem'),
    ).toHaveText(['cross-review'])
    expect(await receipt.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await capture('03-cross-provider-details-light-narrow.png')

    await receipt.getByRole('button', { name: 'Open Agent: Cross-Model Reviewer' }).click()
    await expect(page.locator('.composer-recipient')).toHaveText('@Cross-Model Reviewer')
    await expect(
      page.getByRole('button', { name: 'Configure model for Cross-Model Reviewer' }),
    ).toContainText('Review Model V1')
    await capture('04-cross-provider-opened-agent.png')
  } finally {
    await Promise.all([primaryModel.close(), reviewModel.close()])
  }
})

test('Coordinator creates a multi-Agent Team batch in one Confirm setup approval', async ({
  application,
  directory,
}, info) => {
  let created = false
  let reviewProfileId = ''
  let skillId = ''
  const primaryModel = await codexServer((request, count): CodexResponseItem[] => {
    if (created) return [codexResponse('Created your 3-member delivery team.')]
    created = true
    const tool = request.tools.find(({ name }) => name?.endsWith('_create_agent'))?.name
    if (!tool) throw new Error('Coordinator create_agent tool not found.')
    return [
      {
        type: 'function_call',
        id: `item-${count}`,
        call_id: `call-${count}`,
        name: tool,
        arguments: JSON.stringify({
          reason: 'Set up Frontend, Backend, and Cross-Model Reviewer together.',
          agents: [
            {
              name: 'Frontend Implementer',
              prompt: 'Build and verify UI components.',
            },
            {
              name: 'Backend Implementer',
              prompt: 'Implement backend APIs and persistence.',
              plugins: [skillId],
            },
            {
              name: 'Cross-Model Reviewer',
              prompt: 'Independently review diffs on Review Model.',
              provider: { type: 'profile', id: reviewProfileId },
              model: 'review-model-v1',
              plugins: [skillId],
            },
          ],
        }),
      },
    ]
  })
  const reviewModel = await codexServer(undefined, [
    { id: 'review-model-v1', name: 'Review Model V1' },
  ])

  try {
    const projectRoot = join(directory, 'Batch team workspace')
    const skillRoot = join(directory, 'delivery-checklist')
    await mkdir(projectRoot)
    await mkdir(skillRoot)
    await writeFile(join(projectRoot, 'README.md'), '# Batch team demo\n')
    await writeFile(
      join(skillRoot, 'SKILL.md'),
      '---\nname: delivery-checklist\ndescription: Verify tests and edge cases.\n---\nCheck regressions.\n',
    )
    const page = await application.firstWindow()
    await application.evaluate(({ BrowserWindow, dialog }, root) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
      Reflect.set(globalThis, 'originalBatchDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    }, projectRoot)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'originalBatchDialog')
        Reflect.deleteProperty(globalThis, 'originalBatchDialog')
      })
    }

    const setup = await page.evaluate(
      async ({ primaryUrl, reviewUrl, skillRoot }) => {
        const { projects } = await window.cohort.bootstrap()
        const project = projects[0]!
        const preview = await window.cohort.previewSkills({ type: 'local', value: skillRoot })
        const imported = await window.cohort.command({
          type: 'import-skills',
          previewId: preview.id,
          selected: [preview.skills[0]!.id],
        })
        const primary = await window.cohort.saveProvider({
          name: 'Release Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl: primaryUrl,
            apiKeyEnv: 'BATCH_PRIMARY_KEY',
          },
          environment: [{ name: 'BATCH_PRIMARY_KEY', value: 'synthetic-primary' }],
        })
        const review = await window.cohort.saveProvider({
          name: 'Review Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl: reviewUrl,
            apiKeyEnv: 'BATCH_REVIEW_KEY',
          },
          environment: [{ name: 'BATCH_REVIEW_KEY', value: 'synthetic-review' }],
        })
        await window.cohort.listProviderModels({ type: 'profile', id: review.profile.id })
        await window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: primary.profile.id },
              model: 'gpt-5.3-codex',
            },
            tools: { builtins: [], permissions: {} },
          },
        })
        return {
          projectId: project.id,
          reviewProfileId: review.profile.id,
          skillId: imported.settings!.global.plugins[0]!.plugin.id,
        }
      },
      { primaryUrl: primaryModel.url, reviewUrl: reviewModel.url, skillRoot },
    )
    reviewProfileId = setup.reviewProfileId
    skillId = setup.skillId

    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const discussionId = (await snapshot()).discussions.find(
      (item) => item.projectId === setup.projectId,
    )!.id
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId,
          title: 'Build delivery team',
        }),
      discussionId,
    )
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })

    await setAppearance(page, 'dark')
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill(
        'Build a 3-member team with Frontend Implementer, Backend Implementer, and Cross-Model Reviewer.',
      )
    await page.getByRole('button', { name: 'Send message', exact: true }).click()

    await expect(
      page.getByRole('heading', { name: 'Configure 3 Agents for this Team', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirm setup', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(0)
    await capture('01-batch-team-confirm-dark.png')

    await page.getByRole('button', { name: 'Confirm setup', exact: true }).click()
    for (const name of ['Frontend Implementer', 'Backend Implementer', 'Cross-Model Reviewer']) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible()
      await expect((await openRoster(page)).getByRole('tab', { name, exact: true })).toBeVisible()
    }
    await expect
      .poll(async () => (await snapshot()).discussions.find(({ id }) => id === discussionId))
      .toMatchObject({ status: 'idle', error: null })
    expect((await snapshot()).approvals).toEqual([])
    await capture('02-batch-team-created-dark.png')

    await setAppearance(page, 'light')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 850),
    )
    await capture('03-batch-team-created-light-narrow.png')
  } finally {
    await Promise.all([primaryModel.close(), reviewModel.close()])
  }
})

test('Coordinator manages Agent Team CRUD conversationally with Manual confirmation and Allow all bypass', async ({
  application,
  directory,
}, info) => {
  let turn = 0
  let step: 'create' | 'update' | 'remove-manual' | 'remove-allow-all' | 'reply' = 'create'
  let builderId = ''
  let reviewerId = ''
  let skillId = ''
  const model = await codexServer((request, count): CodexResponseItem[] => {
    const findTool = (suffix: string) => {
      const name = request.tools.find((tool) => tool.name?.endsWith(suffix))?.name
      if (!name) throw new Error(`Coordinator tool ${suffix} not found.`)
      return name
    }
    if (step === 'create') {
      step = 'reply'
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: findTool('_create_agent'),
          arguments: JSON.stringify({
            reason: 'Create UI Builder and Docs Reviewer.',
            agents: [
              { name: 'UI Builder', prompt: 'Build UI updates.' },
              {
                name: 'Docs Reviewer',
                prompt: 'Review documentation.',
                plugins: [skillId],
              },
            ],
          }),
        },
      ]
    }
    if (step === 'update') {
      step = 'reply'
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: findTool('_update_agent'),
          arguments: JSON.stringify({
            reason: 'Rename UI Builder to Design Engineer.',
            memberId: builderId,
            changes: { name: 'Design Engineer', prompt: 'Own UI polish and accessibility.' },
          }),
        },
      ]
    }
    if (step === 'remove-manual') {
      step = 'reply'
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: findTool('_remove_agent'),
          arguments: JSON.stringify({
            reason: 'Remove Design Engineer as requested.',
            memberId: builderId,
          }),
        },
      ]
    }
    if (step === 'remove-allow-all') {
      step = 'reply'
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: findTool('_remove_agent'),
          arguments: JSON.stringify({
            reason: 'Remove Docs Reviewer under Allow all.',
            memberId: reviewerId,
          }),
        },
      ]
    }
    turn++
    return [codexResponse(`Completed Team step ${turn}.`)]
  })

  try {
    const projectRoot = join(directory, 'CRUD team workspace')
    const skillRoot = join(directory, 'docs-review-skill')
    await mkdir(projectRoot)
    await mkdir(skillRoot)
    await writeFile(join(projectRoot, 'README.md'), '# Team CRUD demo\n')
    await writeFile(
      join(skillRoot, 'SKILL.md'),
      '---\nname: docs-review\ndescription: Check docs accuracy.\n---\nVerify links.\n',
    )
    const page = await application.firstWindow()
    await application.evaluate(({ BrowserWindow, dialog }, root) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
      Reflect.set(globalThis, 'originalCrudDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    }, projectRoot)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'originalCrudDialog')
        Reflect.deleteProperty(globalThis, 'originalCrudDialog')
      })
    }

    const setup = await page.evaluate(
      async ({ baseUrl, skillRoot }) => {
        const { projects } = await window.cohort.bootstrap()
        const project = projects[0]!
        const preview = await window.cohort.previewSkills({ type: 'local', value: skillRoot })
        const imported = await window.cohort.command({
          type: 'import-skills',
          previewId: preview.id,
          selected: [preview.skills[0]!.id],
        })
        const { profile } = await window.cohort.saveProvider({
          name: 'Team Model',
          provider: {
            type: 'openai',
            wireApi: 'responses',
            baseUrl,
            apiKeyEnv: 'CRUD_MODEL_KEY',
          },
          environment: [{ name: 'CRUD_MODEL_KEY', value: 'synthetic-crud' }],
        })
        await window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: profile.id },
              model: 'gpt-5.3-codex',
            },
            tools: { builtins: [], permissions: {} },
          },
        })
        return {
          projectId: project.id,
          skillId: imported.settings!.global.plugins[0]!.plugin.id,
        }
      },
      { baseUrl: model.url, skillRoot },
    )
    skillId = setup.skillId

    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const discussionId = (await snapshot()).discussions.find(
      (item) => item.projectId === setup.projectId,
    )!.id
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId,
          title: 'Manage project team',
        }),
      discussionId,
    )
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const send = async (nextStep: typeof step, text: string) => {
      step = nextStep
      await composer.fill(text)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
    }
    const waitIdle = async (completedStep: number) => {
      await expect(
        page.getByText(`Completed Team step ${completedStep}.`, { exact: true }),
      ).toBeVisible()
      await expect
        .poll(async () => (await snapshot()).discussions.find(({ id }) => id === discussionId))
        .toMatchObject({ status: 'idle', error: null })
    }
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })

    await setAppearance(page, 'dark')

    // 0. Minimal empty discussion with Set up Agent Team for workspace action card (dark + light narrow)
    const starter = page.getByRole('button', {
      name: 'Set up Agent Team for workspace: fill message draft',
      exact: true,
    })
    await expect(starter).toBeVisible()
    await expect(page.locator('.composer-recipient')).toHaveCount(0)
    await expect(page.getByText(/Describe your goal/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Understand project/ })).toHaveCount(0)
    await capture('00-empty-discussion-team-starter-dark.png')
    await setAppearance(page, 'light')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 720),
    )
    await expect(starter).toBeVisible()
    expect(await starter.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await capture('00b-empty-discussion-team-starter-light-narrow.png')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900),
    )
    await setAppearance(page, 'dark')
    await starter.click()
    await expect(composer).toHaveValue(/set up an Agent Team/i)

    // 1. Create batch
    await send('create', 'Create UI Builder and Docs Reviewer.')
    await expect(
      page.getByRole('heading', { name: 'Configure 2 Agents for this Team', exact: true }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Confirm setup', exact: true }).click()
    await waitIdle(1)
    const afterCreate = (await snapshot()).projects.find(({ id }) => id === setup.projectId)!.team
    builderId = afterCreate.members.find(({ name }) => name === 'UI Builder')!.id
    reviewerId = afterCreate.members.find(({ name }) => name === 'Docs Reviewer')!.id
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'UI Builder', exact: true }),
    ).toBeVisible()
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'Docs Reviewer', exact: true }),
    ).toBeVisible()
    await expect(page.locator('.composer-recipient')).toHaveCount(0)

    // 2. Update member -> renders compact Agent updated receipt card
    await send('update', 'Rename UI Builder to Design Engineer.')
    await waitIdle(2)
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'Design Engineer', exact: true }),
    ).toBeVisible()
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'UI Builder', exact: true }),
    ).toHaveCount(0)
    const updatedCard = page.getByRole('region', { name: 'Design Engineer', exact: true })
    await expect(updatedCard.getByText('Agent updated', { exact: true })).toBeVisible()
    await expect(
      updatedCard.getByText('Updated: Name, Instructions', { exact: true }),
    ).toBeVisible()
    await expect(
      updatedCard.getByRole('button', { name: 'Open Agent: Design Engineer', exact: true }),
    ).toBeVisible()
    await capture('01-agent-updated-card-dark.png')

    // 3. Remove member in Manual mode (asks for Confirm removal)
    await send('remove-manual', 'Remove Design Engineer from the Team.')
    await expect(
      page.getByRole('heading', { name: 'Remove Design Engineer', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirm removal', exact: true })).toBeVisible()
    await capture('02-remove-agent-confirm-dark.png')

    await page.getByRole('button', { name: 'Confirm removal', exact: true }).click()
    await waitIdle(3)
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'Design Engineer', exact: true }),
    ).toHaveCount(0)
    await expect(
      page
        .getByRole('region', { name: 'UI Builder', exact: true })
        .getByText('No longer on this Team'),
    ).toBeVisible()
    await expect(updatedCard.getByText('No longer on this Team')).toBeVisible()
    await capture('03-remove-agent-done-dark.png')

    // 4. Switch to Allow all -> Remove Docs Reviewer without approval prompt
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'set-tool-mode',
          discussionId,
          mode: 'allow_all',
        }),
      discussionId,
    )
    await setAppearance(page, 'light')
    await send('remove-allow-all', 'Remove Docs Reviewer as well.')
    await waitIdle(4)
    await expect(
      (await openRoster(page)).getByRole('tab', { name: 'Docs Reviewer', exact: true }),
    ).toHaveCount(0)
    await expect(
      page
        .getByRole('region', { name: 'Docs Reviewer', exact: true })
        .getByText('No longer on this Team'),
    ).toBeVisible()
    expect((await snapshot()).approvals).toEqual([])
    expect(
      (await snapshot()).projects
        .find(({ id }) => id === setup.projectId)!
        .team.members.map(({ id }) => id),
    ).toEqual(['coordinator'])
    await expect(page.locator('.composer-recipient')).toHaveCount(0)
    await capture('04-remove-agent-allow-all-light.png')
  } finally {
    await model.close()
  }
})
