import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'
import { test } from '../support/feedback-test'
import { openSettings, openTeamSettings } from '../support/settings'
import { codexResponse, codexServer } from '../support/codex-server'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'

const execute = promisify(execFile)

test('named Codex connections persist in Team and Agent settings and run after reload', async ({
  application,
  directory,
}, testInfo) => {
  const server = await codexServer(() => [codexResponse('Codex desktop result.')])
  const source = join(directory, 'source')
  const projectInstructions = 'Fixture instructions for this Codex project.'
  await mkdir(source)
  await writeFile(join(source, 'feature.ts'), 'export const feature = true\n')
  await writeFile(join(source, 'AGENTS.md'), `${projectInstructions}\n`)
  const git = async (...args: string[]) =>
    execute('git', [...(await gitArguments(source)), ...args], {
      cwd: source,
      env: gitEnvironment(),
    })
  await git('init', '--initial-branch=main', '--quiet')
  await git('add', '.')
  await git(
    '-c',
    'user.name=Codex Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '-m',
    'Fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  const page = await application.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await openSettings(page, 'global', 'providers')
    const providers = page.locator('.providers-settings')
    for (const { name, key } of [
      { name: 'Codex Responses', key: 'synthetic-codex-desktop-key' },
      { name: 'Codex - Private', key: 'synthetic-codex-private-key' },
    ]) {
      await providers.getByRole('button', { name: 'New custom connection', exact: true }).click()
      const editor = providers.getByRole('region', { name: 'New custom connection', exact: true })
      await editor.getByRole('textbox', { name: 'Connection name (required)' }).fill(name)
      await editor.getByRole('combobox', { name: 'Harness' }).selectOption('codex')
      await editor.getByRole('textbox', { name: 'Endpoint (required)' }).fill(server.url)
      await expect(
        editor.getByRole('textbox', { name: 'Model hints (one per line)', exact: true }),
      ).toHaveCount(0)
      await editor.getByLabel('Secret value', { exact: true }).fill(key)
      await editor.getByRole('button', { name: 'Save connection', exact: true }).click()
      await expect(
        providers.getByRole('button', { name: `Edit ${name}`, exact: true }),
      ).toBeVisible()
    }
    const profiles = (await page.evaluate(() => window.cohort.bootstrap())).providers!
    const profile = profiles.find((item) => item.name === 'Codex Responses')!
    const custom = profiles.find((item) => item.name === 'Codex - Private')!
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
    await application.evaluate(({ dialog }, source) => {
      Reflect.set(globalThis, 'codexFixtureDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
    }, source)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'codexFixtureDialog')
        Reflect.deleteProperty(globalThis, 'codexFixtureDialog')
      })
    }
    const opened = await page.evaluate(() => window.cohort.bootstrap())
    const project = opened.projects[0]!
    await page.evaluate(
      ({ projectId, team }) => window.cohort.command({ type: 'save-team', projectId, team }),
      {
        projectId: project.id,
        team: { ...project.team, tools: { builtins: [], permissions: {} } },
      },
    )
    await openTeamSettings(await openSettings(page, 'repository'))
    const defaults = page.getByRole('region', { name: 'Team runtime defaults', exact: true })
    await expect(defaults.getByRole('button', { name: 'New custom connection' })).toHaveCount(0)
    await defaults
      .getByRole('combobox', { name: 'Provider', exact: true })
      .selectOption(`profile:${profile.id}`)
    await defaults
      .getByRole('combobox', { name: 'Default model', exact: true })
      .selectOption('gpt-5.3-codex')
    await page.getByRole('button', { name: 'Save Team', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.defaults
            .provider,
      )
      .toEqual({ type: 'profile', id: profile.id })
    await expect(page.getByRole('button', { name: 'Saving...', exact: true })).toHaveCount(0)
    await defaults.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('codex-team-settings.png') })
    await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const discussion = (await page.evaluate(() => window.cohort.bootstrap())).discussions.find(
      (item) => item.projectId === project.id,
    )!
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({ type: 'rename-discussion', discussionId, title: 'Codex desktop' }),
      discussion.id,
    )
    await page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }).click()
    const agent = page.getByRole('dialog', { name: 'Agent settings', exact: true })
    await expect(agent.getByRole('button', { name: 'New custom connection' })).toHaveCount(0)
    await expect(agent.getByLabel('Secret value', { exact: true })).toHaveCount(0)
    const provider = agent.getByRole('combobox', { name: 'Provider', exact: true })
    await expect(provider).toHaveValue(`profile:${profile.id}`)
    await expect(provider.locator('option', { hasText: 'Codex account' })).toHaveCount(1)
    await provider.selectOption({ label: 'Codex - Private' })
    await expect(provider).toHaveValue(`profile:${custom.id}`)
    expect(
      (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]?.provider,
    ).toBeUndefined()
    await agent.getByRole('combobox', { name: 'Model', exact: true }).selectOption('gpt-5.3-codex')
    await agent
      .getByRole('combobox', { name: 'Reasoning effort', exact: true })
      .selectOption('high')
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0],
      )
      .toMatchObject({
        provider: { type: 'profile', id: custom.id },
        model: 'gpt-5.3-codex',
        reasoningEffort: 'high',
      })
    await expect(provider).toBeInViewport()
    await page.screenshot({
      path: testInfo.outputPath('project-saved-connections.png'),
      scale: 'css',
    })
    await page.keyboard.press('Escape')
    await page.reload()
    const restored = await page.evaluate(() => window.cohort.bootstrap())
    expect(restored.projects[0]!.team).toMatchObject({
      defaults: { provider: { type: 'profile', id: profile.id }, model: 'gpt-5.3-codex' },
      members: [
        {
          provider: { type: 'profile', id: custom.id },
          model: 'gpt-5.3-codex',
          reasoningEffort: 'high',
        },
      ],
    })
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Run the Codex fixture.')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(page.getByText('Codex desktop result.', { exact: true })).toBeVisible()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    await expect
      .poll(async () => {
        const state = await snapshot()
        return {
          runs: state.agentRuns,
          discussion: state.discussions.find((item) => item.id === discussion.id),
        }
      })
      .toMatchObject({ runs: [], discussion: { status: 'idle', error: null } })
    const result = (await snapshot()).discussions.find((item) => item.id === discussion.id)!
    expect(result.messages).toContainEqual(
      expect.objectContaining({ role: 'assistant', content: 'Codex desktop result.' }),
    )
    expect(server.requests).toHaveLength(1)
    expect(JSON.stringify(server.requests[0]!.input)).toContain(projectInstructions)
    expect(server.requests[0]!.model).toBe('gpt-5.3-codex')
    expect(server.requests[0]!.reasoning?.effort).toBe('high')
    expect(server.requests[0]!.tools.length).toBeGreaterThan(0)
    expect(
      server.requests[0]!.tools.every(
        (tool) => tool.type === 'function' && tool.name?.startsWith('cohort_'),
      ),
    ).toBe(true)
    expect(server.requests[0]!.headers.authorization).toBe('Bearer synthetic-codex-private-key')
    await page.screenshot({ path: testInfo.outputPath('codex-desktop-result.png') })
    await page.reload()
    await expect(page.getByText('Codex desktop result.', { exact: true })).toBeVisible()
    expect(await readFile(join(source, 'feature.ts'), 'utf8')).toBe('export const feature = true\n')
    expect(errors).toEqual([])
  } finally {
    await server.close()
  }
})
