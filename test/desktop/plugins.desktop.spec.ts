import { expect, type Locator } from '@playwright/test'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { stringify } from 'yaml'
import { test } from '../support/feedback-test'
import { openAgentSettings, openSettings, setAppearance } from '../support/settings'
import { feedbackState } from '../support/feedback'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { IPC } from '../../src/shared/ipc'

const execute = promisify(execFile)

async function openCardActions(card: Locator) {
  const name = await card.getAttribute('aria-label')
  await card.getByRole('button', { name: `More actions for ${name}`, exact: true }).click()
  const menu = card.page().getByRole('dialog', { name: `Actions for ${name}`, exact: true })
  await expect(menu).toBeVisible()
  return menu
}

test('real desktop reflows the compact Plugin grid and keeps MCP updates in the library', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const nativeWindow = await application.browserWindow(page)
  const projectPath = join(await realpath(directory), 'fixture-project')
  const source = join(projectPath, 'skills', 'release-review')
  const configDirectory = join(projectPath, '.tools')
  const configPath = join(configDirectory, 'mcp.json')
  await Promise.all([
    mkdir(source, { recursive: true }),
    mkdir(configDirectory, { recursive: true }),
  ])
  const skillFile = join(source, 'SKILL.md')
  const skillContent = (version?: string) =>
    `---\nname: release-review\ndescription: Check the release notes.\n${version ? `metadata:\n  version: "${version}"\n` : ''}---\nReview the release notes before publishing.\n`
  const writeSkill = (version?: string) => writeFile(skillFile, skillContent(version))
  const safeGit = await gitArguments(projectPath)
  const git = async (...args: string[]) =>
    (
      await execute('git', [...safeGit, '-c', 'commit.gpgsign=false', ...args], {
        cwd: projectPath,
        env: gitEnvironment(),
      })
    ).stdout.trim()
  await writeSkill()
  await git('init', '--initial-branch=main', '--quiet')
  await git('add', '.')
  await git(
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Versionless Skill fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  const commitLabel = (await git('rev-parse', 'HEAD')).slice(0, 5)
  let version = '1.4.0'
  let toolName = 'find_release'
  const requests: string[] = []
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    let body = ''
    request.setEncoding('utf8').on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => {
      const { id, method } = JSON.parse(body)
      requests.push(method)
      if (id === undefined) {
        response.writeHead(202).end()
        return
      }
      const result =
        method === 'initialize'
          ? {
              protocolVersion: '2025-11-25',
              serverInfo: { name: 'Release notes', version },
              capabilities: { tools: {} },
            }
          : { tools: [{ name: toolName, inputSchema: { type: 'object', properties: {} } }] }
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture has no HTTP address.')
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: { 'Release notes': { url: `http://127.0.0.1:${address.port}/mcp` } },
      }),
    )
    await application.evaluate(
      ({ dialog }, paths) => {
        Reflect.set(globalThis, 'pluginUpdateOriginalPicker', dialog.showOpenDialog)
        const picks = [paths.projectPath, paths.configPath]
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picks.shift()!] })
      },
      { projectPath, configPath },
    )
    try {
      await page.evaluate(() => window.cohort.openProject())
      const chosen = await page.evaluate(() =>
        window.cohort.chooseToolImportSource({ kind: 'mcp' }),
      )
      if (!chosen) throw new Error('Expected the selected config file.')
      await page.evaluate(async (sourceId) => {
        const preview = await window.cohort.previewToolImport({
          requestId: crypto.randomUUID(),
          sourceIds: [sourceId],
        })
        await window.cohort.command({
          type: 'import-tool-capabilities',
          previewId: preview.id,
          selected: preview.candidates.map(({ id }) => id),
          copyConfiguredValues: [],
        })
      }, chosen.id)
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'pluginUpdateOriginalPicker')
        Reflect.deleteProperty(globalThis, 'pluginUpdateOriginalPicker')
      })
    }
    const entries = await page.evaluate(
      async ({ path, id }) => {
        const preview = await window.cohort.previewSkills({ type: 'local', value: path })
        await window.cohort.command({
          type: 'import-skills',
          previewId: preview.id,
          selected: preview.skills.map(({ id }) => id),
        })
        const state = await window.cohort.command({
          type: 'add-mcp-plugins',
          plugins: [
            {
              credentials: {},
              plugin: {
                id,
                name: 'Standalone local tools',
                type: 'mcp',
                transport: 'stdio',
                command: 'cohort-fixture-must-not-start',
                args: [],
                url: '',
                environment: [],
                enabled: true,
              },
            },
          ],
        })
        const entries = state.settings!.global.plugins
        const projectId = state.activeProjectId!
        const memberId = state.projects.find(({ id }) => id === projectId)!.team.members[0]!.id
        await window.cohort.command({
          type: 'use-library-plugins',
          ids: entries.slice(0, 2).map(({ plugin }) => plugin.id),
          target: { projectId, memberId },
        })
        await window.cohort.command({ type: 'create-discussion', projectId })
        return entries
      },
      { path: source, id: randomUUID() },
    )
    const skill = entries.find(({ plugin }) => plugin.type === 'skill')!.plugin
    if (skill.type !== 'skill') throw new Error('Expected the managed Skill.')
    await setAppearance(page, 'dark')
    const settings = await openSettings(page)
    await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
    const cards = settings
      .getByRole('region', { name: 'Skills & MCP', exact: true })
      .getByRole('article')
    const skillCard = settings.getByRole('article', { name: 'release-review', exact: true })
    const serviceCard = settings.getByRole('article', { name: 'Release notes', exact: true })
    const columns = () =>
      cards.evaluateAll(
        (elements) =>
          new Set(elements.map((element) => Math.round(element.getBoundingClientRect().left))).size,
      )
    const skillTab = settings.getByRole('tab', { name: 'Skills', exact: true })
    const serverTab = settings.getByRole('tab', { name: 'MCP Servers', exact: true })
    const assertCompact = async (card: Locator, maxHeight: number) => {
      await expect(card).toBeVisible()
      const { height, width, fits } = await card.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        width: element.clientWidth,
        fits: element.scrollWidth <= element.clientWidth,
      }))
      const name = await card.getAttribute('aria-label')
      expect(height, `${name} at ${width}px wide`).toBeLessThanOrEqual(maxHeight)
      expect(fits).toBe(true)
      const details = (await card.locator('summary').boundingBox())!
      const more = (await card.getByRole('button', { name: /More actions for/ }).boundingBox())!
      expect(details.x + details.width).toBeLessThan(more.x)
      expect(Math.abs(details.y + details.height / 2 - (more.y + more.height / 2))).toBeLessThan(3)
      await expect(card.getByText('Referenced by Team definitions:')).toHaveCount(0)
    }
    await expect(skillTab).toHaveAttribute('aria-selected', 'true')
    await expect(settings.getByRole('button', { name: 'Add tools' })).toHaveCount(0)
    await expect(skillCard.getByText(`Version ${commitLabel}`, { exact: true })).toBeVisible()
    await expect(skillCard.getByText('Check the release notes.')).toBeVisible()
    await expect(cards).toHaveCount(1)
    await assertCompact(skillCard, 172)
    const skillTile = (await skillCard.boundingBox())!
    expect(skillTile.width).toBeLessThanOrEqual(300)
    await expect(
      skillCard.getByText(join('skills', 'release-review'), { exact: true }),
    ).toBeVisible()
    await expect(skillCard.getByText('Local folder', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('00-skills-dark.png') })
    await skillTab.press('ArrowRight')
    await expect(serverTab).toBeFocused()
    await expect(skillCard).toHaveCount(0)
    await expect(settings.getByRole('button', { name: 'Add Skill' })).toHaveCount(0)
    await expect(serviceCard.getByRole('button', { name: 'Connect and check' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('01-mcp-cards.png') })
    const httpMenu = await openCardActions(serviceCard)
    const connect = httpMenu.getByRole('button', { name: 'Connect and check' })
    await expect(connect).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('02-http-menu.png') })
    await connect.click()
    await expect(httpMenu).toBeHidden()
    await expect(serviceCard.getByText('Version 1.4.0', { exact: true })).toBeVisible()
    await expect(cards).toHaveCount(2)
    await expect.poll(columns).toBe(2)
    await assertCompact(serviceCard, 148)
    await expect(serviceCard.getByText(join('.tools', 'mcp.json'), { exact: true })).toBeVisible()
    await expect(serviceCard.getByText('Manual sources', { exact: true })).toHaveCount(0)
    const standalone = settings.getByRole('article', { name: 'Standalone local tools' })
    await expect(standalone.getByText('Manual setup', { exact: true })).toHaveCount(0)
    for (const card of [serviceCard, standalone]) {
      const tile = (await card.boundingBox())!
      expect(tile.height).toBeCloseTo(skillTile.height, 0)
      expect(tile.width).toBeCloseTo(skillTile.width, 0)
    }
    const menu = await openCardActions(standalone)
    await expect(menu.getByRole('button', { name: 'Update Standalone local tools' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(standalone.getByRole('button', { name: /More actions/ })).toBeFocused()
    const details = serviceCard.getByText('Details (1 tool)', { exact: true })
    const fullSource = serviceCard.getByText(configPath, { exact: true })
    const tool = serviceCard.getByText('find_release', { exact: true })
    await expect(fullSource).toBeHidden()
    await expect(tool).toBeHidden()
    await page.screenshot({ path: testInfo.outputPath('01-plugin-grid-wide-dark.png') })
    await serverTab.press('Home')
    await expect(skillTab).toBeFocused()
    await expect(cards).toHaveCount(1)
    expect((await skillCard.boundingBox())!.width).toBeCloseTo(skillTile.width, 0)
    await page.screenshot({ path: testInfo.outputPath('02-plugin-grid-filtered-dark.png') })
    await serverTab.click()
    await expect(cards).toHaveCount(2)
    await details.press('Enter')
    await expect(fullSource).toBeVisible()
    await expect(tool).toBeVisible()
    await expect(skillCard).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('03-plugin-grid-details-dark.png') })
    await nativeWindow.evaluate((window) => window.setSize(1120, 800))
    await expect.poll(columns).toBe(2)
    await expect(details).toBeFocused()
    await expect(tool).toBeVisible()
    await details.press('Enter')
    await expect(tool).toBeHidden()
    await page.screenshot({ path: testInfo.outputPath('04-plugin-grid-two-columns-dark.png') })
    await skillTab.click()
    const skillDetails = skillCard.getByText('Details', { exact: true })
    await skillDetails.press('Enter')
    await expect(
      skillCard.getByText(join('plugins', 'skills', skill.id), { exact: true }),
    ).toBeVisible()
    await skillDetails.press('Enter')

    await writeSkill('2.0.0')
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    const skills = await openAgentSettings(page, 'Coordinator', 'Skills')
    const fromSkills = skills.getByRole('button', { name: 'Update release-review', exact: true })
    await expect(
      skills.getByRole('checkbox', { name: 'Use release-review', exact: true }),
    ).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('03-chat-skills-dark.png') })
    await fromSkills.click()
    const single = page.getByRole('dialog', { name: 'Update release-review', exact: true })
    await expect(single.getByRole('button', { name: 'Apply update', exact: true })).toBeEnabled()
    await expect(single.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await single.getByText('Changes and Team impact', { exact: true }).click()
    await expect(single.getByText('Changed: SKILL.md', { exact: true })).toBeVisible()
    await expect(
      single.getByText('Agents using this definition: fixture-project / Coordinator'),
    ).toBeVisible()
    expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toBe(skillContent())
    await page.screenshot({ path: testInfo.outputPath('04-skill-review-dark.png') })
    await single.getByRole('button', { name: 'Apply update', exact: true }).click()
    await expect(single.getByRole('status')).toHaveText('1 updated.')
    await page.screenshot({ path: testInfo.outputPath('05-skill-result-dark.png') })
    await single.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(fromSkills).toBeFocused()
    expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toContain('2.0.0')
    await page.keyboard.press('Escape')

    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await setAppearance(page, 'light')
    await openSettings(page)
    await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
    await expect.poll(columns).toBe(1)
    await skillCard.scrollIntoViewIfNeeded()
    await expect(skillCard).toBeInViewport({ ratio: 0.99 })
    await page.screenshot({ path: testInfo.outputPath('06-skills-narrow-light.png') })
    await serverTab.click()
    await assertCompact(serviceCard, 128)
    await expect.poll(columns).toBe(1)
    await expect(serviceCard).toBeInViewport({ ratio: 0.99 })
    await page.screenshot({ path: testInfo.outputPath('06-plugin-grid-one-column-light.png') })
    await writeSkill('3.0.0')
    version = '1.5.0'
    toolName = 'read_release'
    const updateAll = settings.getByRole('button', { name: 'Update all', exact: true })
    await updateAll.click()
    const bulk = page.getByRole('dialog', { name: 'Update all Skills & MCP servers', exact: true })
    const applyAll = bulk.getByRole('button', { name: 'Apply 2 updates', exact: true })
    await expect(applyAll).toBeInViewport()
    await expect(bulk.getByText('Skipped', { exact: true })).toBeVisible()
    await expect(bulk.getByText('Version 1.4.0 \u2192 1.5.0', { exact: true })).toBeVisible()
    await expect(serviceCard.getByText('Version 1.4.0', { exact: true })).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath('07-bulk-review-narrow-light.png') })
    await applyAll.click()
    await expect(bulk.getByRole('status')).toHaveText('2 updated.')
    await page.screenshot({ path: testInfo.outputPath('08-bulk-result-narrow-light.png') })
    await bulk.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(updateAll).toBeFocused()
    await expect(serviceCard.getByText('Version 1.5.0', { exact: true })).toBeVisible()
    await skillTab.click()
    await expect(skillCard.getByText('Version 3.0.0', { exact: true })).toBeVisible()
    expect(requests).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'initialize',
      'notifications/initialized',
      'tools/list',
    ])

    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          'Release notes': {
            command: 'cohort-fixture-must-not-start',
          },
        },
      }),
    )
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    const tools = await openAgentSettings(page, 'Coordinator', 'Tools')
    const selection = tools.getByRole('checkbox', { name: 'Use Release notes', exact: true })
    await expect(selection).toBeChecked()
    await expect(tools.getByRole('button', { name: /^Update\b/ })).toHaveCount(0)
    await expect(tools.getByRole('button', { name: 'Add tools', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('09-chat-tools-narrow-light.png') })
    await tools.getByRole('button', { name: 'Manage library', exact: true }).click()
    const fromSettings = serviceCard.getByRole('button', { name: 'More actions for Release notes' })
    await expect(fromSettings).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('10-library-from-tools-narrow-light.png') })
    await fromSettings.press('Enter')
    const update = page.getByRole('button', { name: 'Update Release notes', exact: true })
    await expect(update).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('10-library-menu-light.png') })
    await update.click()
    const connection = page.getByRole('dialog', { name: 'Update Release notes', exact: true })
    const change = connection.getByRole('button', { name: 'Apply connection change', exact: true })
    await expect(change).toBeInViewport()
    await expect(
      connection.getByText('New command: cohort-fixture-must-not-start', { exact: true }),
    ).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('11-connection-review-narrow-light.png') })
    await change.click()
    await expect(connection.getByRole('status')).toHaveText('1 updated.')
    await page.screenshot({ path: testInfo.outputPath('12-connection-result-narrow-light.png') })
    await connection.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(fromSettings).toBeFocused()
    await expect(serviceCard.locator('.warning')).toHaveCount(0)
    await expect(serviceCard.getByText(/Start and check/)).toHaveCount(0)
    await serviceCard.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('13-library-after-update-narrow-light.png') })
    const localMenu = await openCardActions(serviceCard)
    await expect(
      localMenu.getByRole('button', { name: 'Start and check' }),
    ).toHaveAccessibleDescription(/cohort-fixture-must-not-start/)
    await page.screenshot({ path: testInfo.outputPath('14-local-menu-light.png') })
    await page.keyboard.press('Escape')
    await expect(localMenu).toBeHidden()
    await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(selection).toBeChecked()
    await expect(tools.getByRole('button', { name: /^Update\b/ })).toHaveCount(0)
    await page.screenshot({
      path: testInfo.outputPath('14-chat-tools-after-update-narrow-light.png'),
    })
    expect(requests.filter((method) => method === 'tools/list')).toHaveLength(2)
    expect(requests).not.toContain('tools/call')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('real desktop manages the library separately from Agent selection and checks MCP without calling tools', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const source = join(directory, 'skill-source')
  await mkdir(join(source, 'scripts'), { recursive: true })
  const markdown =
    '---\nname: desktop-skill\ndescription: Instructions for the desktop import test.\n---\nUse these instructions.\n'
  await writeFile(join(source, 'SKILL.md'), markdown)
  await writeFile(
    join(source, 'scripts', 'check.mjs'),
    'throw new Error("Import must not execute this")\n',
  )
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await settings.getByRole('button', { name: 'Add Skill', exact: true }).click()
  const skillDialog = page.getByRole('dialog', { name: 'Add Skill', exact: true })
  await skillDialog
    .getByRole('textbox', { name: 'Skill folder or GitHub URL', exact: true })
    .fill(source)
  await skillDialog.getByRole('button', { name: 'Preview Skills', exact: true }).click()
  await expect(
    skillDialog.getByRole('checkbox', { name: 'Import desktop-skill', exact: true }),
  ).toBeChecked()
  await expect(skillDialog.getByText('Contains scripts.', { exact: false })).toBeVisible()
  await skillDialog.getByRole('button', { name: 'Add to library', exact: true }).click()
  await expect(skillDialog).toBeHidden()
  await expect(settings.getByRole('button', { name: 'Add Skill', exact: true })).toBeFocused()
  let snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const skill = snapshot.settings!.global.plugins.find(
    (entry) => entry.plugin.name === 'desktop-skill',
  )!.plugin
  if (skill.type !== 'skill') throw new Error('Expected an imported Skill.')
  expect(skill.directory).not.toBe(source)
  expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toBe(markdown)
  expect(await readFile(join(source, 'SKILL.md'), 'utf8')).toBe(markdown)

  const projectRoot = join(directory, 'plugin-project')
  await mkdir(projectRoot)
  await writeFile(join(projectRoot, 'feature.ts'), 'export const value = 1\n')
  await application.evaluate(({ dialog }, root) => {
    Reflect.set(globalThis, 'pluginOriginalOpenDialog', dialog.showOpenDialog)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
  }, projectRoot)
  try {
    await page.evaluate(() => window.cohort.openProject())
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = Reflect.get(globalThis, 'pluginOriginalOpenDialog')
      Reflect.deleteProperty(globalThis, 'pluginOriginalOpenDialog')
    })
  }
  snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const project = snapshot.projects.find((project) => project.id === snapshot.activeProjectId)!
  expect(project.name).toBe('plugin-project')
  const team = structuredClone(project.team)
  team.members.push({
    id: 'reviewer',
    name: 'Reviewer',
    prompt: 'Review carefully.',
    model: null,
    plugins: [],
  })
  await page.evaluate(
    ({ projectId, team }) => window.cohort.command({ type: 'save-team', projectId, team }),
    { projectId: project.id, team },
  )
  const originalTools = structuredClone(team.tools)
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await page.getByRole('button', { name: 'New discussion', exact: true }).first().click()
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  const options = await openAgentSettings(page, 'Reviewer', 'Skills')
  const skillSelection = options.getByRole('checkbox', { name: 'Use desktop-skill', exact: true })
  const searchSkills = options.getByRole('searchbox', { name: 'Search Skills', exact: true })
  await expect(skillSelection).not.toBeChecked()
  await searchSkills.fill('desktop')
  await expect(skillSelection).not.toBeChecked()
  await options.getByRole('button', { name: 'Manage library', exact: true }).click()
  const skillCard = settings.getByRole('article', { name: 'desktop-skill', exact: true })
  await expect(skillCard.getByText('skill-source', { exact: true })).toBeVisible()
  const actions = await openCardActions(skillCard)
  await expect(
    actions.getByRole('button', { name: 'Remove desktop-skill from library' }),
  ).toBeEnabled()
  await skillCard.getByRole('heading').click()
  await expect(actions).toBeHidden()
  await expect(settings.getByRole('button', { name: /Enable(d)? for/ })).toHaveCount(0)
  expect(
    (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members.map(
      (member) => member.plugins,
    ),
  ).toEqual([[], []])
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(options.getByRole('tab', { name: 'Skills', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await searchSkills.fill('desktop')
  await skillSelection.check()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[1]!
          .plugins,
    )
    .toEqual([skill.id])
  await expect(skillSelection).toBeEnabled()
  await page.keyboard.press('Escape')
  await setAppearance(page, 'light')
  await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await openAgentSettings(page, 'Coordinator', 'Tools')
  await page.screenshot({ path: testInfo.outputPath('chat-tools-options.png') })
  await options.getByRole('button', { name: 'Add tools', exact: true }).click()
  const toolDialog = page.getByRole('dialog', { name: 'Add tools', exact: true })
  const started = join(directory, 'mcp-started.log')
  const called = join(directory, 'mcp-called.log')
  const config = {
    mcpServers: {
      'Fixture tools': {
        command: process.execPath,
        args: [resolve('test\\support\\mcp-plugin-fixture.mjs')],
        env: {
          COHORT_MCP_START_LOG: started,
          COHORT_MCP_CALL_LOG: called,
          COHORT_PLUGIN_TEST_TOKEN: 'synthetic-desktop-secret',
        },
      },
    },
  }
  await toolDialog.getByRole('combobox', { name: 'Connection', exact: true }).selectOption('config')
  const configInput = toolDialog.getByRole('textbox', {
    name: 'MCP configuration JSON',
    exact: true,
  })
  await configInput.fill(JSON.stringify(config, null, 2))
  const enableTools = toolDialog.getByRole('button', {
    name: 'Add and enable for Coordinator',
    exact: true,
  })
  await expect(toolDialog.getByRole('button', { name: /Preview/ })).toHaveCount(0)
  await expect(enableTools).toBeDisabled()
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(configInput).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('chat-mcp-source.png') })
  await toolDialog
    .getByRole('button', { name: 'Start and check', exact: true })
    .scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('chat-mcp-before-check.png') })
  await toolDialog.getByRole('button', { name: 'Start and check', exact: true }).click()
  await expect(
    toolDialog.getByText('Connected and discovered tools. No tools were called.', { exact: true }),
  ).toBeVisible()
  await expect(toolDialog.getByText('lookup', { exact: true })).toBeVisible()
  expect(await readFile(started, 'utf8')).toBe('started\n')
  await expect(stat(called)).rejects.toMatchObject({ code: 'ENOENT' })
  const token = toolDialog.getByLabel('COHORT_PLUGIN_TEST_TOKEN for Fixture tools', { exact: true })
  await token.fill('synthetic-rotated-token')
  await expect(enableTools).toBeDisabled()
  await expect(toolDialog.getByText('lookup', { exact: true })).toHaveCount(0)
  await toolDialog.getByRole('button', { name: 'Start and check', exact: true }).click()
  await expect(enableTools).toBeEnabled()
  await toolDialog.getByText('lookup', { exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('chat-mcp-checked.png') })
  await enableTools.click()
  await expect(toolDialog).toBeHidden()
  await expect(options).toBeVisible()
  await expect(
    options.getByRole('checkbox', { name: 'Use Fixture tools', exact: true }),
  ).toBeChecked()
  const discoveredTool = options.getByRole('checkbox', { name: /^Use tool plugin_.*\/lookup$/ })
  await expect(discoveredTool).toBeHidden()
  await options.getByLabel('Fixture tools: 1 tool', { exact: true }).click()
  await expect(discoveredTool).toBeChecked()
  expect(await readFile(started, 'utf8')).toBe('started\nstarted\n')
  await expect(stat(called)).rejects.toMatchObject({ code: 'ENOENT' })
  await page.screenshot({ path: testInfo.outputPath('chat-mcp-enabled.png') })
  await page.keyboard.press('Escape')
  await openAgentSettings(page, 'Coordinator', 'Skills')
  await expect(
    options.getByRole('checkbox', { name: 'Use desktop-skill', exact: true }),
  ).not.toBeChecked()
  await expect(
    options.getByRole('checkbox', { name: 'Use Fixture tools', exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const saved = snapshot.projects.find((entry) => entry.id === project.id)!.team
  const tool = snapshot.settings!.global.plugins.find(
    (entry) => entry.plugin.name === 'Fixture tools',
  )!.plugin
  expect(saved.members[0]!.plugins).toEqual([tool.id])
  expect(saved.members[1]!.plugins).toEqual([skill.id])
  expect(saved.defaults.plugins).toEqual([])
  expect(saved.tools).toEqual(originalTools)
  expect(snapshot.toolCatalog?.find((entry) => entry.id.endsWith('/lookup'))).toMatchObject({
    defaultPermission: 'ask',
    mcpPluginId: tool.id,
  })
  expect(await readFile(snapshot.settings!.globalPath, 'utf8')).not.toContain(
    'synthetic-rotated-token',
  )
  expect(
    await readFile(join(directory, 'data', 'plugins', 'credentials.json'), 'utf8'),
  ).not.toContain('synthetic-rotated-token')
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Configure model for Coordinator', exact: true }),
  ).toBeVisible()
  await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await expect(settings.getByRole('button', { name: /Enable(d)? for/ })).toHaveCount(0)
  await expect(
    skillCard.getByText(/^Referenced by Team definitions: plugin-project\./),
  ).toHaveCount(0)
  await openCardActions(skillCard)
  await expect(
    actions.getByRole('button', { name: 'Remove desktop-skill from library' }),
  ).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('00-skill-actions.png') })
  await actions.getByRole('button', { name: 'Disable desktop-skill globally' }).click()
  await expect(actions).toBeHidden()
  await expect(skillCard.getByText('Disabled', { exact: true })).toBeVisible()
  await expect(skillCard.getByRole('button', { name: 'Check files' })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('01-disabled.png') })
  await openCardActions(skillCard)
  await actions.getByRole('button', { name: 'Enable desktop-skill globally' }).click()
  await expect(skillCard.getByRole('button', { name: 'Check files' })).toBeEnabled()
  await openCardActions(skillCard)
  await actions.getByRole('button', { name: 'Remove desktop-skill from library' }).click()
  await expect(skillCard.getByText(/Calls already running/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('02-confirm.png') })
  await skillCard.getByRole('button', { name: 'Remove Skill', exact: true }).click()
  await expect(skillCard).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('03-removed.png') })
  await settings.getByRole('tab', { name: /^MCP Servers/ }).click()
  const toolCard = settings.getByRole('article', { name: 'Fixture tools', exact: true })
  const toolActions = await openCardActions(toolCard)
  await expect(
    toolActions.getByRole('button', { name: 'Remove Fixture tools from library' }),
  ).toBeEnabled()
  await page.keyboard.press('Escape')
  const discussionId = snapshot.discussions.find(
    (discussion) => discussion.projectId === project.id,
  )!.id
  await page.evaluate(
    (discussionId) =>
      window.cohort.command({ type: 'set-tool-mode', discussionId, mode: 'allow_all' }),
    discussionId,
  )
  await toolCard.getByRole('button', { name: 'Configure credentials', exact: true }).click()
  await toolCard
    .getByLabel('COHORT_PLUGIN_TEST_TOKEN for Fixture tools', { exact: true })
    .fill('synthetic-updated-desktop-secret')
  await toolCard.getByRole('button', { name: 'Save credentials', exact: true }).click()
  await expect(toolCard.getByText('Not checked', { exact: true })).toBeVisible()
  const updated = await page.evaluate(() => window.cohort.bootstrap())
  expect(updated.toolPolicies?.find((policy) => policy.discussionId === discussionId)?.mode).toBe(
    'manual',
  )
  expect(
    await readFile(join(directory, 'data', 'plugins', 'credentials.json'), 'utf8'),
  ).not.toContain('synthetic-updated-desktop-secret')
  await openCardActions(toolCard)
  await toolActions.getByRole('button', { name: 'Start and check', exact: true }).click()
  await expect(toolActions).toBeHidden()
  await expect(toolCard.getByText('Ready', { exact: true })).toBeVisible()
  await toolCard.getByRole('button', { name: 'Configure credentials', exact: true }).click()
  await toolCard
    .getByLabel('COHORT_PLUGIN_TEST_TOKEN for Fixture tools', { exact: true })
    .fill('synthetic-retained-draft')
  const changed = structuredClone(updated.settings!.global)
  const changedPlugin = changed.plugins.find((entry) => entry.plugin.id === tool.id)!.plugin
  if (changedPlugin.type !== 'mcp') throw new Error('Expected the tool service.')
  changedPlugin.args.push('--changed-connection')
  await writeFile(updated.settings!.globalPath, stringify(changed))
  await page.evaluate(() => window.cohort.command({ type: 'reload-settings' }))
  await expect(toolCard.getByText(/connection changed elsewhere/)).toBeVisible()
  await expect(
    toolCard.getByLabel('COHORT_PLUGIN_TEST_TOKEN for Fixture tools', { exact: true }),
  ).toHaveValue('synthetic-retained-draft')
  await expect(
    toolCard.getByRole('button', { name: 'Save credentials', exact: true }),
  ).toBeDisabled()
  await toolCard.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(toolCard.getByText('Not checked', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('plugin-library.png') })
})

test('chat adds a Skill in one action and keeps invalid sources editable', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const root = join(directory, 'Capability setup')
  const source = join(directory, 'review-checklist')
  const empty = join(directory, 'empty-skills')
  await mkdir(root)
  await mkdir(empty)
  await mkdir(join(source, 'scripts'), { recursive: true })
  const markdown =
    '---\nname: review-checklist\ndescription: Review changes with a short checklist.\n---\nSummarize risks and verification.\n'
  await writeFile(join(source, 'SKILL.md'), markdown)
  await writeFile(join(source, 'scripts', 'check.mjs'), 'throw new Error("Do not start this")')
  await application.evaluate(
    ({ dialog }, selections) => {
      const open = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        const path = selections.shift()
        if (!selections.length) dialog.showOpenDialog = open
        return path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] }
      }
    },
    [root, source],
  )
  await page.evaluate(() => window.cohort.openProject())
  await setAppearance(page, 'dark')
  await page.getByRole('button', { name: 'New discussion', exact: true }).first().click()
  const options = await openAgentSettings(page, 'Coordinator', 'Skills')
  await options.getByRole('button', { name: 'Add Skill', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add Skill', exact: true })
  const input = dialog.getByRole('textbox', { name: 'Skill folder or GitHub URL', exact: true })
  const enable = dialog.getByRole('button', { name: 'Add and enable', exact: true })
  await expect(input).toBeFocused()
  await expect(enable).toBeDisabled()
  await input.fill(empty)
  await enable.click()
  await expect(dialog.getByRole('alert')).toContainText(/no skill/i)
  await expect(input).toHaveValue(empty)
  await dialog.getByRole('button', { name: 'Choose Skill folder', exact: true }).click()
  await expect(input).toHaveValue(source)
  await expect(dialog.getByRole('button', { name: /Preview/ })).toHaveCount(0)
  await expect(enable).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('chat-skill-source.png') })
  await application.evaluate(({ ipcMain }, channel) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers')
    if (!(handlers instanceof Map)) throw new Error('Expected native IPC handlers.')
    const command = handlers.get(channel)
    if (typeof command !== 'function') throw new Error('Expected command handler.')
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, input) => {
      if (input.type !== 'import-skills') return command(event, input)
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, command)
      throw new Error('Fixture save refused')
    })
  }, IPC.command)
  await enable.click()
  await expect(dialog.getByRole('alert')).toContainText('Fixture save refused')
  const edited = markdown.replace('Summarize risks and verification.', 'Edited after submission.')
  await writeFile(join(source, 'SKILL.md'), edited)
  await enable.click()
  await expect(dialog).toBeHidden()
  await expect(
    options.getByRole('checkbox', { name: 'Use review-checklist', exact: true }),
  ).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('chat-skill-enabled.png') })
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  const skill = saved.settings!.global.plugins[0]!.plugin
  if (skill.type !== 'skill') throw new Error('Expected the imported Skill.')
  expect(saved.settings!.global.plugins).toHaveLength(1)
  expect(saved.projects[0]!.team.members[0]!.plugins).toEqual([skill.id])
  expect(skill.directory).not.toBe(source)
  expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toBe(markdown)
  expect(await readFile(join(source, 'SKILL.md'), 'utf8')).toBe(edited)
})

test('Codex and Claude Code Agents can enable an imported Skill in Project settings', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const source = join(directory, 'review-checklist')
  const root = join(directory, 'skills-project')
  await mkdir(source)
  await mkdir(root)
  await writeFile(
    join(source, 'SKILL.md'),
    '---\nname: review-checklist\ndescription: Review the change using the checklist.\n---\nSummarize risks before suggesting edits.\n',
  )
  await application.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
  }, root)
  const { projectId, skillId } = await page.evaluate(async (source) => {
    const preview = await window.cohort.previewSkills({ type: 'local', value: source })
    const imported = await window.cohort.command({
      type: 'import-skills',
      previewId: preview.id,
      selected: [preview.skills[0]!.id],
    })
    const skillId = imported.settings!.global.plugins[0]!.plugin.id
    await window.cohort.openProject()
    const snapshot = await window.cohort.bootstrap()
    const project = snapshot.projects.find((item) => item.id === snapshot.activeProjectId)!
    const team = project.team
    team.members.push(
      {
        id: 'codex',
        name: 'Codex',
        settingsMode: 'explicit',
        provider: { type: 'codex' },
        model: 'codex-fixture',
        prompt: 'Review the project.',
        plugins: [],
      },
      {
        id: 'claude-code',
        name: 'Claude Code',
        settingsMode: 'explicit',
        provider: { type: 'claude-code' },
        model: 'claude-fixture',
        prompt: 'Review the project.',
        plugins: [],
      },
    )
    await window.cohort.command({ type: 'save-team', projectId: project.id, team })
    return { projectId: project.id, skillId }
  }, source)
  await page.getByRole('button', { name: 'New discussion', exact: true }).first().click()
  for (const [memberId, name, theme] of [
    ['codex', 'Codex', 'light'],
    ['claude-code', 'Claude Code', 'dark'],
  ] as const) {
    await setAppearance(page, theme)
    await page.getByRole('tab', { name, exact: true }).click()
    const settings = await openAgentSettings(page, name, 'Skills')
    const skill = settings.getByRole('checkbox', { name: 'Use review-checklist', exact: true })
    await expect(skill).toBeEnabled()
    await expect(skill).not.toBeChecked()
    await settings.getByRole('searchbox', { name: 'Search Skills', exact: true }).fill('review')
    await expect(skill).toBeEnabled()
    await expect(skill).not.toBeChecked()
    await skill.check()
    await expect
      .poll(() =>
        page.evaluate(
          async ({ projectId, memberId }) =>
            (await window.cohort.bootstrap()).projects
              .find(({ id }) => id === projectId)
              ?.team.members.find(({ id }) => id === memberId)?.plugins,
          { projectId, memberId },
        ),
      )
      .toEqual([skillId])
    await expect(skill).toBeChecked()
    await expect(settings.getByText('1 selected', { exact: true })).toBeVisible()
    await settings.screenshot({ path: testInfo.outputPath(`${memberId}-assigned-skill.png`) })
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  }
})

test('lost Skill previews refresh in place, retain selections, and require review before import', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const source = join(directory, 'refresh-skill-source')
  for (const name of ['refresh-selected', 'refresh-skipped']) {
    await mkdir(join(source, name), { recursive: true })
    await writeFile(
      join(source, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Original preview instructions.\n---\nOriginal contents.\n`,
    )
  }
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await settings.getByRole('button', { name: 'Add Skill', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add Skill', exact: true })
  await dialog
    .getByRole('textbox', { name: 'Skill folder or GitHub URL', exact: true })
    .fill(source)
  await dialog.getByRole('button', { name: 'Preview Skills', exact: true }).click()
  await dialog.getByRole('checkbox', { name: 'Import refresh-skipped', exact: true }).uncheck()
  await page.evaluate(async (source) => {
    for (let index = 0; index < 3; index += 1)
      await window.cohort.previewSkills({ type: 'local', value: source })
  }, source)
  await dialog.getByRole('button', { name: 'Add to library', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Refresh the preview to continue')
  await expect(dialog.getByRole('alert')).not.toContainText('Error invoking remote method')
  await expect(dialog.getByRole('button', { name: 'Add to library', exact: true })).toBeDisabled()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import refresh-selected', exact: true }),
  ).toBeChecked()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import refresh-skipped', exact: true }),
  ).not.toBeChecked()
  const changeButton = await dialog
    .getByRole('button', { name: 'Change source', exact: true })
    .boundingBox()
  const refreshButton = await dialog
    .getByRole('button', { name: 'Refresh preview', exact: true })
    .boundingBox()
  if (!changeButton || !refreshButton) throw new Error('Expected the preview recovery actions.')
  expect(refreshButton.x - changeButton.x - changeButton.width).toBeGreaterThanOrEqual(8)
  const markdown =
    '---\nname: refresh-selected\ndescription: Updated instructions for explicit review.\n---\nReviewed refreshed contents.\n'
  await writeFile(join(source, 'refresh-selected', 'SKILL.md'), markdown)
  await dialog.getByRole('button', { name: 'Refresh preview', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Review the Skills before adding')
  await expect(
    dialog.getByText('Updated instructions for explicit review.', { exact: true }),
  ).toBeVisible()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import refresh-selected', exact: true }),
  ).toBeChecked()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import refresh-skipped', exact: true }),
  ).not.toBeChecked()
  const before = await page.evaluate(() => window.cohort.bootstrap())
  expect(
    before.settings!.global.plugins.some((entry) => entry.plugin.name.startsWith('refresh-')),
  ).toBe(false)
  await page.screenshot({ path: testInfo.outputPath('skill-preview-recovered.png') })
  await dialog.getByRole('button', { name: 'Add to library', exact: true }).click()
  await expect(dialog).toBeHidden()
  const added = (
    await page.evaluate(() => window.cohort.bootstrap())
  ).settings!.global.plugins.filter((entry) => entry.plugin.name.startsWith('refresh-'))
  expect(added).toHaveLength(1)
  const plugin = added[0]!.plugin
  if (plugin.type !== 'skill') throw new Error('Expected the selected Skill.')
  expect(plugin.name).toBe('refresh-selected')
  expect(await readFile(join(plugin.directory, 'SKILL.md'), 'utf8')).toBe(markdown)
})

test('guided dialogs contain focus, retain failed drafts, and fit the minimum window in both themes', async ({
  application,
  openFeedback,
}, testInfo) => {
  const state = feedbackState()
  state.agentRuns = []
  const page = await openFeedback(state)
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.setSize(900, 620))
  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    await openAgentSettings(page, 'Coordinator', 'Tools')
    await page
      .getByRole('dialog', { name: 'Agent settings', exact: true })
      .getByRole('button', { name: 'Add tools', exact: true })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Add tools', exact: true })
    await expect(dialog.locator('header').getByRole('button')).toHaveCount(0)
    await expect(
      dialog.getByRole('textbox', { name: 'Service address', exact: true }),
    ).toBeFocused()
    await dialog.getByRole('combobox', { name: 'Connection', exact: true }).selectOption('config')
    const configuration = dialog.getByRole('textbox', {
      name: 'MCP configuration JSON',
      exact: true,
    })
    await configuration.fill('{"type":"sse","url":"https://example.invalid"}')
    await expect(dialog.getByRole('alert')).toContainText('unsupported MCP configuration')
    await expect(configuration).toHaveValue('{"type":"sse","url":"https://example.invalid"}')
    await expect(
      dialog.getByRole('button', { name: 'Add and enable for Coordinator', exact: true }),
    ).toBeDisabled()
    await page.keyboard.press('Control+Tab')
    await expect(dialog).toBeVisible()
    expect(
      (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team.members[0]!.name,
    ).toBe('Coordinator')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport()
    await expect(dialog.getByRole('heading', { name: 'Add tools', exact: true })).toBeInViewport({
      ratio: 1,
    })
    expect(
      await dialog.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return (
          bounds.left >= 0 &&
          bounds.right <= innerWidth &&
          bounds.top >= 0 &&
          bounds.bottom <= innerHeight
        )
      }),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`plugin-dialog-${theme}.png`) })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
})

test('Plugins, tools and updates remain editable without warnings while an Agent is running', async ({
  openFeedback,
}, testInfo) => {
  const state = feedbackState()
  state.agentRuns = [
    {
      projectId: state.projects[0]!.id,
      discussionId: state.discussions[0]!.id,
      runId: 'active-run',
      memberId: 'coordinator',
      owner: 'user',
      phase: 'discussion',
      startedAt: Date.now(),
    },
  ]
  state.discussions[0]!.status = 'running'
  state.settings = {
    ...state.settings!,
    global: {
      ...state.settings!.global,
      plugins: [
        {
          plugin: {
            id: 'live-skill',
            name: 'Live Skill',
            type: 'skill',
            enabled: true,
            directory: 'C:\\CohortData\\plugins\\skills\\live-skill',
          },
          source: { type: 'local', location: 'C:\\Skills\\live-skill' },
          addedAt: 1,
          version: '1.0.0',
        },
        {
          plugin: {
            id: 'live-mcp',
            name: 'Live MCP',
            type: 'mcp',
            enabled: true,
            transport: 'http',
            url: 'https://live.example.invalid/mcp',
            command: '',
            args: [],
            environment: ['API_TOKEN'],
            headerEnvironment: { Authorization: 'API_TOKEN' },
          },
          source: { type: 'manual', location: 'https://live.example.invalid/mcp' },
          addedAt: 2,
        },
      ],
    },
  }
  const page = await openFeedback(state)

  // Chat Tools popover works while running with no error/warning.
  await setAppearance(page, 'light')
  const popover = await openAgentSettings(page, 'Coordinator', 'Tools')
  const toolsTabPanel = popover.getByRole('tabpanel', { name: 'Tools', exact: true })
  await expect(
    toolsTabPanel.getByRole('checkbox', { name: 'Use Live MCP', exact: true }),
  ).toBeEnabled()
  await expect(
    toolsTabPanel.getByRole('checkbox', { name: 'Use shell tools', exact: true }),
  ).toBeEnabled()
  await expect(toolsTabPanel.locator('.warning, .error')).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath('live-run-chat-tools-light.png'),
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')

  // the global library settings shows no "Stop active Agent work" warning and keeps credentials/remove/update enabled.
  await setAppearance(page, 'dark')
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await expect(settings.getByText(/Stop active Agent work/i)).toHaveCount(0)
  await settings.getByRole('tab', { name: /^MCP Servers/ }).click()
  const mcpCard = settings.getByRole('article', { name: 'Live MCP', exact: true })
  await expect(
    mcpCard.getByRole('button', { name: 'Configure credentials', exact: true }),
  ).toBeEnabled()
  const mcpActions = await openCardActions(mcpCard)
  await expect(
    mcpActions.getByRole('button', { name: 'Remove Live MCP from library' }),
  ).toBeEnabled()
  await page.keyboard.press('Escape')
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click()
  const skillActions = await openCardActions(settings.getByRole('article', { name: 'Live Skill' }))
  await expect(skillActions.getByRole('button', { name: 'Update Live Skill' })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('live-skill-actions-dark.png') })
  await page.keyboard.press('Escape')
  await expect(skillActions).toBeHidden()
  await page.screenshot({
    path: testInfo.outputPath('live-run-plugins-settings-dark.png'),
    animations: 'disabled',
  })
})
