import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from '../support/feedback-test'
import {
  openAgentSettings,
  openSettings,
  setAppearance,
  setReducedTransparency,
} from '../support/settings'
import { IPC } from '../../src/shared/ipc'

async function file(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function nativeSelection(
  application: ElectronApplication,
  path: string,
  action: () => Promise<unknown>,
): Promise<void> {
  await application.evaluate(({ dialog }, selected) => {
    Reflect.set(globalThis, 'toolImportOriginalOpenDialog', dialog.showOpenDialog)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
  }, path)
  try {
    await action()
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = Reflect.get(globalThis, 'toolImportOriginalOpenDialog')
      Reflect.deleteProperty(globalThis, 'toolImportOriginalOpenDialog')
    })
  }
}

async function openImport(page: Page, entryScreenshot?: string) {
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  if (entryScreenshot) await page.screenshot({ path: entryScreenshot })
  await settings.getByRole('button', { name: 'Import from tools', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Import from tools', exact: true })
  await expect(
    dialog.getByRole('button', { name: 'Choose Skill folder', exact: true }),
  ).toBeEnabled()
  for (const source of await dialog
    .locator('label.tool-import-source-line')
    .filter({ hasText: 'Codex Skills' })
    .getByRole('checkbox')
    .all())
    await source.uncheck()
  return { settings, dialog }
}

async function handoffProject(application: ElectronApplication, directory: string) {
  const page = await application.firstWindow()
  const projectPath = join(directory, 'handoff-project')
  await file(join(projectPath, 'source.ts'), 'export const value = 1\n')
  await file(
    join(directory, 'home', '.agents', 'skills', 'handoff-skill', 'SKILL.md'),
    '---\nname: handoff-skill\ndescription: Contextual import fixture.\n---\nInstructions.\n',
  )
  const started = join(directory, 'must-not-start.log')
  await file(
    join(directory, 'home', '.copilot', 'mcp-config.json'),
    JSON.stringify({
      mcpServers: {
        'Handoff MCP': {
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started')`],
          env: { COHORT_TEST_HANDOFF_MISSING: 'synthetic-not-copied' },
        },
      },
    }),
  )
  await nativeSelection(application, projectPath, () =>
    page.evaluate(() => window.cohort.openProject()),
  )
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const project = snapshot.projects.find((item) => item.id === snapshot.activeProjectId)!
  await page.evaluate(
    (projectId) => window.cohort.command({ type: 'create-discussion', projectId }),
    project.id,
  )
  return { page, project, started }
}

function addHandoffReviewer(page: Page, projectId: string) {
  return page.evaluate(
    ({ projectId, memberId }) =>
      window.cohort.command({
        type: 'create-agent',
        projectId,
        agent: {
          id: memberId,
          name: 'Reviewer',
          prompt: 'Review carefully.',
          provider: { type: 'copilot' },
          model: null,
          plugins: [],
          settingsMode: 'explicit',
        },
      }),
    { projectId, memberId: randomUUID() },
  )
}

async function clearSources(importer: Locator) {
  for (const source of await importer.locator('input[name="sourceLocations"]').all())
    await source.uncheck()
}

async function chooseHandoffSkill(importer: Locator) {
  await expect(
    importer.getByRole('button', { name: 'Choose Skill folder', exact: true }),
  ).toBeEnabled()
  await clearSources(importer)
  await importer
    .locator('label.tool-import-source-line')
    .filter({ hasText: 'Shared Skills' })
    .first()
    .getByRole('checkbox')
    .check()
}

async function previewHandoff(importer: Locator) {
  await chooseHandoffSkill(importer)
  await expect(
    importer.getByRole('checkbox', { name: 'Copilot CLI MCP', exact: true }),
  ).toHaveCount(0)
  await importer.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(importer.getByRole('button', { name: 'Import and select in draft' })).toBeDisabled()
  await importer.getByRole('checkbox', { name: 'Select all', exact: true }).check()
}

for (const { theme, width } of [
  { theme: 'light', width: 900 },
  { theme: 'dark', width: 1280 },
]) {
  test(`contextual import returns to the intact creation draft with one modal in ${theme}`, async ({
    application,
    directory,
  }) => {
    const { page, project, started } = await handoffProject(application, directory)
    const nativeWindow = await application.browserWindow(page)
    await nativeWindow.evaluate((window, width) => window.setSize(width, 720), width)
    await setAppearance(page, theme)
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill('Retain the conversation draft')
    await message.evaluate((element) => element.setAttribute('data-import-retained', 'yes'))
    await page.getByRole('button', { name: 'New Agent', exact: true }).click()
    const create = page.getByRole('dialog', { name: 'New Agent', exact: true })
    await create
      .getByRole('textbox', { name: 'Name (required)', exact: true })
      .fill('Import reviewer')
    await create
      .getByRole('textbox', { name: 'Instructions (required)', exact: true })
      .fill('Keep these draft instructions.')
    await create.locator('summary').filter({ hasText: 'Runtime and advanced settings' }).click()
    const add = create.getByRole('button', { name: 'Add Skill', exact: true })
    await add.scrollIntoViewIfNeeded()
    const scroll = await create
      .locator('.agent-create-body')
      .evaluate((element) => element.scrollTop)
    await add.click()
    const addDialog = page.getByRole('dialog', { name: 'Add Skill', exact: true })
    await expect(create).toBeHidden()
    await expect(page.locator('dialog:modal')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(create).toBeVisible()
    await expect(add).toBeFocused()
    await expect(create.locator('.agent-create-advanced')).toHaveAttribute('open', '')
    const resumed = await create.locator('.agent-create-body').evaluate((element) => ({
      top: element.scrollTop,
      limit: element.scrollHeight - element.clientHeight,
    }))
    expect(Math.abs(resumed.top - Math.min(scroll, resumed.limit))).toBeLessThanOrEqual(1)
    await add.click()
    await addDialog.getByRole('button', { name: 'Import from tools…', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import Skills', exact: true })
    await expect(page.locator('dialog:modal')).toHaveCount(1)
    await previewHandoff(importer)
    await expect(importer).toContainText('Selections take effect after Create Agent.')
    await expect(
      importer.getByRole('checkbox', { name: 'Import handoff-skill', exact: true }),
    ).toBeChecked()
    await expect(
      importer.getByRole('checkbox', { name: 'Import Handoff MCP', exact: true }),
    ).toHaveCount(0)
    await importer.getByRole('button', { name: 'Import and select in draft', exact: true }).click()
    await expect(importer).toBeHidden()
    await expect(create).toBeVisible()
    await expect(page.locator('dialog:modal')).toHaveCount(1)
    await expect(add).toBeFocused()
    await expect(create.getByRole('textbox', { name: 'Name (required)', exact: true })).toHaveValue(
      'Import reviewer',
    )
    await expect(
      create.getByRole('textbox', { name: 'Instructions (required)', exact: true }),
    ).toHaveValue('Keep these draft instructions.')
    await expect(create.locator('.agent-create-advanced')).toHaveAttribute('open', '')
    await expect(
      create.getByRole('checkbox', { name: 'Use handoff-skill', exact: true }),
    ).toBeChecked()
    const mcp = create.getByRole('checkbox', { name: 'Use Handoff MCP', exact: true })
    await expect(mcp).toHaveCount(0)
    const imported = await page.evaluate(() => window.cohort.bootstrap())
    expect(imported.projects[0]!.team).toEqual(project.team)
    expect(imported.settings!.global.plugins).toHaveLength(1)
    await expect(page.locator('textarea[data-import-retained="yes"]')).toHaveValue(
      'Retain the conversation draft',
    )
    await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
    if (theme === 'dark') {
      await expect(create.locator('header').getByRole('button')).toHaveCount(0)
      await create.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(create).toBeHidden()
      const discarded = await page.evaluate(() => window.cohort.bootstrap())
      expect(discarded.projects[0]!.team).toEqual(project.team)
      expect(discarded.settings!.global.plugins).toEqual(imported.settings!.global.plugins)
      return
    }
    await create.getByRole('button', { name: 'Create Agent', exact: true }).click()
    await expect(create).toBeHidden()
    const saved = await page.evaluate(() => window.cohort.bootstrap())
    expect(saved.projects[0]!.team.members).toHaveLength(2)
    expect(new Set(saved.projects[0]!.team.members[1]!.plugins)).toEqual(
      new Set(imported.settings!.global.plugins.map((entry) => entry.plugin.id)),
    )
    expect(saved.projects[0]!.team.defaults).toEqual(project.team.defaults)
    expect(saved.agentRuns).toEqual([])
    await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await expect(message).toHaveValue('Retain the conversation draft')
    await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  })
}

test('contextual import retries only failed assignment and restores the original Agent menu', async ({
  application,
  directory,
}, testInfo) => {
  const { page, project, started } = await handoffProject(application, directory)
  await mkdir(join(directory, 'home', '.claude', 'skills'), { recursive: true })
  const added = await addHandoffReviewer(page, project.id)
  const memberId = added.projects[0]!.team.members[1]!.id
  await setAppearance(page, 'dark')
  await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
  await openAgentSettings(page, 'Reviewer', 'Skills')
  const menu = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  await menu.getByRole('button', { name: 'Add Skill', exact: true }).click()
  const addSkill = page.getByRole('dialog', { name: 'Add Skill', exact: true })
  await expect(addSkill).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('chat-import-entry.png') })
  await addSkill.getByRole('button', { name: 'Import from tools…', exact: true }).click()
  const importer = page.getByRole('dialog', { name: /^Import (Skills|MCP Servers)$/ })
  const header = importer.locator('header')
  const selectAll = header.getByRole('checkbox', { name: 'Select all', exact: true })
  const enable = importer.getByRole('button', {
    name: 'Import and enable for Reviewer',
    exact: true,
  })
  await expect(
    importer.getByRole('button', { name: 'Choose Skill folder', exact: true }),
  ).toBeEnabled()
  await expect(selectAll).toHaveCount(0)
  await expect(importer.getByText('Reviewer', { exact: true })).toBeVisible()
  await expect(enable).toBeDisabled()
  await expect(importer.locator('input[name="sourceLocations"]:checked')).toHaveCount(0)
  await expect(importer.getByRole('button', { name: 'Review items', exact: true })).toHaveCount(0)
  await expect(importer.getByRole('combobox', { name: 'Tool format', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('chat-import-sources.png') })
  const title = importer.getByRole('heading', { name: 'Import Skills', exact: true })
  await title.hover()
  await importer.getByRole('button', { name: 'Source folders for GitHub Copilot CLI' }).hover()
  const folders = importer.getByRole('tooltip')
  await expect(folders.getByText(join(directory, 'home', '.agents'), { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('chat-import-source-folders.png') })
  await title.hover()
  await expect(folders).toBeHidden()
  const capabilities = importer.getByRole('group', { name: 'Items to import', exact: true })
  await importer.getByRole('checkbox', { name: 'Claude Skills', exact: true }).check()
  const empty = capabilities.getByText('No items found in the selected sources.', { exact: true })
  await expect(empty).toBeVisible()
  await expect(selectAll).toHaveCount(0)
  await expect(enable).toBeDisabled()
  await empty.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('chat-import-empty.png') })
  await chooseHandoffSkill(importer)
  const skill = capabilities.getByRole('checkbox', { name: 'Import handoff-skill', exact: true })
  await expect(skill).not.toBeChecked()
  await expect(enable).toBeDisabled()
  await expect(importer.getByRole('button', { name: 'Choose MCP file' })).toHaveCount(0)
  await expect(importer.getByText('Copilot CLI MCP')).toHaveCount(0)
  await importer.getByRole('button', { name: /Hide sources/ }).click()
  await expect(importer.getByRole('button', { name: 'Choose Skill folder' })).toBeHidden()
  await expect(importer.getByRole('combobox', { name: 'Import capability type' })).toHaveCount(0)
  await importer.getByRole('searchbox').fill('HANDOFF')
  await skill.check()
  await expect(header.getByRole('checkbox', { name: 'Select all shown' })).toBeChecked()
  await expect(enable).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('chat-import-selection.png') })
  await importer.getByRole('button', { name: /Show sources/ }).click()
  await importer.getByRole('checkbox', { name: 'Claude Skills', exact: true }).check()
  const shared = importer.getByRole('checkbox', { name: 'Shared Skills', exact: true }).first()
  await shared.uncheck()
  await expect(empty).toBeVisible()
  await shared.check()
  await expect(skill).toBeChecked()
  await application.evaluate(({ ipcMain }, channel) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers')
    if (!(handlers instanceof Map)) throw new Error('Expected native IPC handlers.')
    const command = handlers.get(channel)
    if (typeof command !== 'function') throw new Error('Expected command handler.')
    Reflect.set(globalThis, 'handoffOriginalCommand', command)
    Reflect.set(globalThis, 'handoffImports', 0)
    Reflect.set(globalThis, 'handoffAssignments', 0)
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, input) => {
      if (input.type === 'import-tool-capabilities')
        Reflect.set(globalThis, 'handoffImports', Reflect.get(globalThis, 'handoffImports') + 1)
      if (input.type === 'use-library-plugins') {
        const attempts = Reflect.get(globalThis, 'handoffAssignments') + 1
        Reflect.set(globalThis, 'handoffAssignments', attempts)
        if (attempts === 1) throw new Error('Fixture assignment refused')
      }
      return command(event, input)
    })
  }, IPC.command)
  try {
    await enable.click()
    await expect(importer.getByRole('alert')).toContainText('saved in the library')
    await expect(importer.getByRole('alert')).toContainText('Fixture assignment refused')
    await page.screenshot({ path: testInfo.outputPath('chat-import-retry.png') })
    const pending = await page.evaluate(() => window.cohort.bootstrap())
    expect(pending.settings!.global.plugins).toHaveLength(1)
    expect(
      pending.projects[0]!.team.members.find((member) => member.id === memberId)!.plugins,
    ).toEqual([])
    await importer.getByRole('button', { name: 'Retry selection', exact: true }).click()
    await expect(importer).toBeHidden()
    await expect(menu).toBeVisible()
    await expect(
      menu.getByRole('checkbox', { name: 'Use handoff-skill', exact: true }),
    ).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('chat-import-enabled.png') })
    expect(
      await application.evaluate(() => ({
        imports: Reflect.get(globalThis, 'handoffImports'),
        assignments: Reflect.get(globalThis, 'handoffAssignments'),
      })),
    ).toEqual({ imports: 1, assignments: 2 })
  } finally {
    await application.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, Reflect.get(globalThis, 'handoffOriginalCommand'))
      for (const key of ['handoffOriginalCommand', 'handoffImports', 'handoffAssignments'])
        Reflect.deleteProperty(globalThis, key)
    }, IPC.command)
  }
  await menu.getByRole('tab', { name: 'Tools', exact: true }).click()
  await menu.getByRole('button', { name: 'Add tools', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Add tools' })
    .getByRole('button', { name: 'Import from tools' })
    .click()
  await expect(importer).toHaveAccessibleName('Import MCP Servers')
  await expect(importer.getByText('Reviewer', { exact: true })).toBeVisible()
  await expect(importer.getByRole('button', { name: 'Choose Skill folder' })).toHaveCount(0)
  await expect(importer.getByText('Shared Skills')).toHaveCount(0)
  const chooseMcpFile = importer.getByRole('button', { name: 'Choose MCP file', exact: true })
  await expect(chooseMcpFile).toBeEnabled()
  await nativeSelection(application, join(directory, 'home', '.copilot', 'mcp-config.json'), () =>
    chooseMcpFile.click(),
  )
  const mcp = capabilities.getByRole('checkbox', { name: 'Import Handoff MCP', exact: true })
  await expect(mcp).not.toBeChecked()
  await expect(enable).toBeDisabled()
  await mcp.check()
  const copy = capabilities.getByRole('checkbox', {
    name: 'Copy configured values to encrypted storage for Handoff MCP',
    exact: true,
  })
  await expect(copy).toBeEnabled()
  await expect(copy).not.toBeChecked()
  await copy.scrollIntoViewIfNeeded()
  await expect(copy).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('chat-mcp-selection.png') })
  await enable.click()
  await expect(importer).toBeHidden()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.settings!.global.plugins).toHaveLength(2)
  expect(saved.projects[0]!.team.members[0]).toEqual(project.team.members[0])
  expect(
    saved.projects[0]!.team.members.find((member) => member.id === memberId)!.plugins,
  ).toHaveLength(2)
  const savedMcp = saved.settings!.global.plugins.find(
    ({ plugin }) => plugin.name === 'Handoff MCP',
  )!
  expect(saved.pluginCredentialNames?.[savedMcp.plugin.id] ?? []).toEqual([])
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  await menu.getByRole('tab', { name: 'Tools', exact: true }).click()
  await expect(menu.getByRole('checkbox', { name: 'Use Handoff MCP', exact: true })).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('chat-import-tool-enabled.png') })
  await menu.getByRole('tab', { name: 'Skills', exact: true }).click()
  await menu.getByRole('button', { name: 'Add Skill', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Add Skill', exact: true })
    .getByRole('button', { name: 'Import from tools…', exact: true })
    .click()
  await chooseHandoffSkill(importer)
  await expect(skill).not.toBeChecked()
  await expect(importer.getByText('Reuse from library', { exact: true })).toHaveCount(1)
  await skill.check()
  await enable.click()
  await expect(importer).toBeHidden()
  expect(
    (await page.evaluate(() => window.cohort.bootstrap())).settings!.global.plugins,
  ).toHaveLength(2)
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
})

test('contextual imports update Team and New Agent drafts without submitting other edits', async ({
  application,
  directory,
}) => {
  const { page, project, started } = await handoffProject(application, directory)
  const added = await addHandoffReviewer(page, project.id)
  const savedTeam = added.projects[0]!.team
  const settings = await openSettings(page, 'repository')
  const roster = settings.getByRole('region', { name: 'Agents', exact: true })
  const reviewer = roster.getByRole('button', { name: 'Reviewer', exact: true })
  const editor = settings.locator('.team-agent-editor')
  const coordinatorInstructions = editor.getByRole('textbox', { name: 'Instructions', exact: true })
  await coordinatorInstructions.fill('Unsaved Coordinator instructions')
  const capabilities = editor.locator('summary').filter({ hasText: /^Capabilities/ })
  await reviewer.click()
  await capabilities.click()
  const importButton = editor.getByRole('button', { name: 'Add Skill', exact: true })
  await importButton.click()
  await page
    .getByRole('dialog', { name: 'Add Skill' })
    .getByRole('button', { name: 'Import from tools…' })
    .click()
  const importer = page.getByRole('dialog', { name: 'Import Skills', exact: true })
  await previewHandoff(importer)
  await expect(importer.getByText(/Selections take effect after Save Team/)).toBeVisible()
  await importer.getByRole('button', { name: 'Import and select in draft', exact: true }).click()
  await expect(importer).toBeHidden()
  await expect(reviewer).toHaveAttribute('aria-pressed', 'true')
  await expect(importButton).toBeFocused()
  await editor.getByRole('button', { name: 'Add tools', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Add tools' })
    .getByRole('button', { name: 'Import from tools…' })
    .click()
  const servers = page.getByRole('dialog', { name: 'Import MCP Servers' })
  await expect(servers.getByRole('checkbox', { name: 'Copilot CLI MCP' })).toBeChecked()
  await servers.getByRole('button', { name: 'Review items' }).click()
  await servers.getByRole('checkbox', { name: 'Import Handoff MCP' }).check()
  await servers.getByRole('button', { name: 'Import and select in draft' }).click()
  await expect(servers).toBeHidden()
  const skill = editor.getByRole('checkbox', { name: 'Use handoff-skill', exact: true })
  await expect(skill).toBeChecked()
  await roster.getByRole('button', { name: 'Coordinator', exact: true }).click()
  await expect(coordinatorInstructions).toHaveValue('Unsaved Coordinator instructions')
  await capabilities.click()
  await expect(skill).not.toBeChecked()
  await expect(editor.getByText(/capabilities selected in this draft/)).toHaveCount(0)
  await reviewer.click()
  await capabilities.click()
  await expect(skill).toBeChecked()
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    savedTeam,
  )
  await settings.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await page.getByRole('button', { name: 'New Agent', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'New Agent', exact: true })
  const name = create.getByRole('textbox', { name: 'Name (required)', exact: true })
  await name.fill('MCP specialist')
  await create
    .getByRole('textbox', { name: 'Instructions (required)', exact: true })
    .fill('Review the imported service configuration.')
  const connect = create.getByRole('button', { name: 'Add tools', exact: true })
  await connect.click()
  const add = page.getByRole('dialog', { name: 'Add tools', exact: true })
  await expect(add.getByText(/selections wait for Create Agent/)).toBeVisible()
  await add.getByRole('textbox', { name: 'Service name', exact: true }).fill('Draft-only MCP')
  await add
    .getByRole('textbox', { name: 'Service address', exact: true })
    .fill('https://draft.example.invalid/mcp')
  await add.getByRole('button', { name: 'Preview tool services', exact: true }).click()
  await add.getByRole('button', { name: 'Add and select in draft', exact: true }).click()
  await expect(add).toBeHidden()
  await expect(name).toHaveValue('MCP specialist')
  await expect(connect).toBeFocused()
  await expect(
    create.getByRole('checkbox', { name: 'Use Draft-only MCP', exact: true }),
  ).toBeChecked()
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(
    savedTeam,
  )
  await create.getByRole('button', { name: 'Create Agent', exact: true }).click()
  await expect(create).toBeHidden()
  const saved = await page.evaluate(() => window.cohort.bootstrap())
  expect(saved.projects[0]!.team.members[0]!.prompt).toBe(project.team.members[0]!.prompt)
  expect(saved.projects[0]!.team.members.slice(0, -1)).toEqual(savedTeam.members)
  expect(saved.projects[0]!.team.members.at(-1)).toMatchObject({
    name: 'MCP specialist',
    plugins: saved.projects[0]!.team.plugins.map((plugin) => plugin.id),
  })
  expect(saved.projects[0]!.team.plugins.map((plugin) => plugin.name)).toEqual(['Draft-only MCP'])
  expect(saved.settings!.global.plugins).toHaveLength(3)
  await openSettings(page, 'repository')
  await roster.getByRole('button', { name: 'Coordinator', exact: true }).click()
  await expect(coordinatorInstructions).toHaveValue('Unsaved Coordinator instructions')
  await settings.getByRole('button', { name: 'Edit JSON', exact: true }).click()
  const json = JSON.parse(
    await settings.getByRole('textbox', { name: 'Team Definition JSON', exact: true }).inputValue(),
  )
  expect(json.plugins).toHaveLength(2)
  expect(json.members).toHaveLength(savedTeam.members.length)
  expect(json.members[0].plugins).toEqual([])
  expect(json.members[1].plugins).toHaveLength(2)
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('real desktop previews portable sources, imports immutable copies without starting tools, and handles duplicates and changes', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const home = join(directory, 'home')
  const shared = join(home, '.agents', 'skills', 'shared-imported')
  const reference = join(shared, 'references', 'notes.md')
  const executed = join(directory, 'skill-executed.log')
  await file(
    join(shared, 'SKILL.md'),
    '---\nname: shared-imported\ndescription: A portable source Skill.\n---\nRead the references.\n',
  )
  await file(reference, 'Approved supporting bytes.\n')
  await file(
    join(shared, 'scripts', 'never-run.mjs'),
    `import { appendFile } from 'node:fs/promises'\nawait appendFile(${JSON.stringify(executed)}, 'executed\\n')\n`,
  )
  await file(
    join(home, '.agents', 'skills', 'forked', 'SKILL.md'),
    '---\nname: forked\ndescription: Native fork fixture.\ncontext: fork\n---\nInstructions.\n',
  )
  const cache = join(home, '.claude', 'plugins', 'cache')
  await file(
    join(cache, 'fixture', '1.0', 'skills', 'cached-skill', 'SKILL.md'),
    '---\nname: cached-skill\ndescription: Cached Plugin component.\n---\nInstructions.\n',
  )
  const project = join(directory, 'source-project')
  const projectSkills = join(project, '.github', 'skills')
  await file(
    join(projectSkills, 'repository-skill', 'SKILL.md'),
    '---\nname: repository-skill\ndescription: Repository fixture.\n---\nInstructions.\n',
  )
  await file(join(project, '.github', 'mcp.json'), '{"mcpServers":{}}')
  await nativeSelection(application, project, () =>
    page.evaluate(() => window.cohort.openProject()),
  )
  const before = await page.evaluate(() => window.cohort.bootstrap())
  const team = before.projects[0]!.team
  const working = join(directory, 'mcp-working')
  await mkdir(working)
  const started = join(directory, 'mcp-started.log')
  const called = join(directory, 'mcp-called.log')
  const cwdLog = join(directory, 'mcp-cwd.log')
  const configPath = join(home, '.copilot', 'mcp-config.json')
  const config = {
    mcpServers: {
      'Fixture source tools': {
        command: process.execPath,
        args: [resolve('test\\support\\mcp-plugin-fixture.mjs')],
        cwd: working,
        env: {
          COHORT_MCP_START_LOG: started,
          COHORT_MCP_CALL_LOG: called,
          COHORT_MCP_CWD_LOG: cwdLog,
          COHORT_TEST_TOOL_IMPORT_AUTH: 'synthetic-imported-token',
        },
      },
      'Needs review tools': {
        command: 'node',
        env: { COHORT_TEST_UNCOPIED_TOKEN: 'synthetic-unselected-token' },
      },
    },
  }
  await file(configPath, JSON.stringify(config))
  await file(
    join(home, '.codex', 'config.toml'),
    '[mcp_servers.disabled]\ncommand="node"\nenabled=false\n',
  )
  const profileRoot = join(home, 'AppData', 'Roaming', 'Code', 'User')
  await file(join(profileRoot, 'mcp.json'), '{"servers":{}}')
  await file(
    join(profileRoot, 'profiles', 'fixture-profile', 'mcp.json'),
    '{// native JSONC\n"servers":{"VS input service":{"command":"node","env":{"TOKEN":"${input:token}"}}},"inputs":[{"id":"token","type":"promptString","password":true}],}',
  )
  await setAppearance(page, 'dark')
  await setReducedTransparency(page, true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 560, height: 760 })
  let { settings, dialog } = await openImport(page, testInfo.outputPath('global-import-entry.png'))
  const body = dialog.locator('.plugin-dialog-body')
  const header = dialog.locator('header')
  const selectAll = header.getByRole('checkbox', { name: 'Select all', exact: true })
  await expect(selectAll).toHaveCount(0)
  const sharedSources = dialog.getByRole('checkbox', { name: 'Shared Skills', exact: true })
  await expect(sharedSources).toHaveCount(3)
  await expect(sharedSources.nth(0)).toBeChecked()
  await expect(sharedSources.nth(0)).toHaveAccessibleDescription('skills')
  await expect(sharedSources.nth(1)).toBeChecked()
  const cached = dialog.getByRole('checkbox', { name: 'Cached Claude Plugin Skills', exact: true })
  await expect(cached).not.toBeChecked()
  await expect(cached).toHaveAccessibleDescription(join('plugins', 'cache'))
  const copilot = dialog.getByRole('group', { name: 'GitHub Copilot CLI', exact: true })
  const repository = copilot.getByRole('group', { name: 'This repository' }).getByRole('checkbox', {
    name: 'Repository Copilot Skills',
    exact: true,
  })
  await expect(repository).toBeVisible()
  await expect(repository).not.toBeChecked()
  await expect(repository).toHaveAccessibleDescription(join('.github', 'skills'))
  const vsProfile = dialog.getByRole('checkbox', {
    name: 'VS Code profile fixture-profile',
    exact: true,
  })
  await expect(vsProfile).toBeChecked()
  await expect(vsProfile).toHaveAccessibleDescription(
    join('profiles', 'fixture-profile', 'mcp.json'),
  )
  await expect(dialog.getByRole('checkbox', { name: 'VS Code MCP', exact: true })).toBeChecked()
  await expect(body).not.toContainText(directory, { useInnerText: true })
  const sourceWidth = await body.evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(sourceWidth).toBeLessThanOrEqual(1)
  await expect(dialog.getByRole('button', { name: 'Close tool import', exact: true })).toHaveCount(
    0,
  )
  await page.screenshot({ path: testInfo.outputPath('global-import-sources.png') })
  const copilotFolders = copilot.getByRole('button', {
    name: 'Source folders for GitHub Copilot CLI',
  })
  const copilotPaths = copilot.getByRole('tooltip')
  const title = dialog.getByRole('heading', { name: 'Import from tools', exact: true })
  await copilotFolders.hover()
  await expect(copilotPaths.getByText(join(home, '.copilot'), { exact: true })).toBeVisible()
  await expect(copilotPaths.getByText(join(home, '.agents'), { exact: true })).toBeVisible()
  await expect(copilotPaths.getByText(before.projects[0]!.path, { exact: true })).toHaveCount(1)
  const tooltipBounds = (await copilotPaths.boundingBox())!
  const triggerBounds = (await copilotFolders.boundingBox())!
  expect(tooltipBounds.x).toBeGreaterThanOrEqual(0)
  expect(tooltipBounds.x + tooltipBounds.width).toBeLessThanOrEqual(560)
  expect(tooltipBounds.y).toBeGreaterThanOrEqual(0)
  expect(tooltipBounds.y + tooltipBounds.height).toBeLessThanOrEqual(760)
  expect(
    Math.min(
      Math.abs(tooltipBounds.y - triggerBounds.y - triggerBounds.height),
      Math.abs(tooltipBounds.y + tooltipBounds.height - triggerBounds.y),
    ),
  ).toBeLessThanOrEqual(4)
  await page.screenshot({ path: testInfo.outputPath('global-import-source-folders.png') })
  await copilotPaths.hover()
  await expect(copilotPaths).toBeVisible()
  await title.hover()
  await expect(copilotPaths).toBeHidden()
  await title.focus()
  await page.keyboard.press('Tab')
  const codex = dialog.getByRole('group', { name: 'Codex', exact: true })
  const codexFolders = codex.getByRole('button', { name: 'Source folders for Codex' })
  await expect(codexFolders).toBeFocused()
  await expect(codexFolders).toHaveAttribute('aria-expanded', 'true')
  await expect(
    codex.getByRole('tooltip').getByText(join(home, '.codex'), { exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(codexFolders).toHaveAttribute('aria-expanded', 'false')
  await expect(codex.getByRole('tooltip')).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(codexFolders).toBeFocused()
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  const sharedCard = dialog.getByRole('article', { name: 'shared-imported', exact: true })
  await expect(sharedCard).toHaveCount(1)
  await expect(
    sharedCard.getByRole('checkbox', { name: 'Import shared-imported', exact: true }),
  ).toBeChecked()
  await expect(title).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Import 1 item', exact: true })).toBeEnabled()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import Needs review tools' }),
  ).not.toBeChecked()
  await expect(dialog.getByText('No compatible resources were found in this source.')).toHaveCount(
    0,
  )
  await expect(selectAll).toBeChecked({ indeterminate: true })
  const titleBounds = (await title.boundingBox())!
  const selectAllBounds = (await selectAll.boundingBox())!
  expect(selectAllBounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width)
  await page.screenshot({ path: testInfo.outputPath('global-import-items.png') })
  await body.evaluate((element) => (element.scrollTop = element.scrollHeight))
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await expect(selectAll).toBeInViewport({ ratio: 1 })
  expect((await selectAll.boundingBox())!.y).toBeCloseTo(selectAllBounds.y, 0)
  await page.screenshot({ path: testInfo.outputPath('global-import-scroll-select-all.png') })
  await body.evaluate((element) => (element.scrollTop = 0))
  await page.keyboard.press('Tab')
  await expect(selectAll).toBeFocused()
  const unsupported = dialog.getByRole('checkbox', { name: 'Import forked', exact: true })
  const disabledAtSource = dialog.getByRole('checkbox', { name: 'Import disabled', exact: true })
  await expect(unsupported).toBeDisabled()
  await expect(disabledAtSource).not.toBeChecked()
  await selectAll.press('Space')
  await expect(selectAll).toBeChecked()
  await expect(disabledAtSource).toBeChecked()
  await expect(unsupported).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Import 5 items', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('global-import-select-all.png') })
  const typeFilter = dialog.getByRole('combobox', { name: 'Import capability type' })
  await typeFilter.selectOption('mcp')
  const shown = header.getByRole('checkbox', { name: 'Select all shown' })
  await shown.uncheck()
  await expect(dialog.locator('footer')).toContainText(/\d+ Skills? · 0 MCP servers selected/)
  await page.screenshot({ path: testInfo.outputPath('global-import-filtered.png') })
  await dialog.getByRole('button', { name: 'View selected' }).click()
  await expect(sharedCard).toBeVisible()
  await expect(dialog.getByRole('article', { name: 'Fixture source tools' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('global-import-selected.png') })
  await dialog.getByRole('button', { name: 'Back to results' }).click()
  await expect(typeFilter).toHaveValue('mcp')
  await shown.check()
  await typeFilter.selectOption('all')
  await selectAll.press('Space')
  await expect(selectAll).not.toBeChecked()
  await expect(dialog.locator('footer')).toContainText('0 Skills · 0 MCP servers selected')
  await expect(dialog.getByRole('button', { name: 'Import 0 items', exact: true })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('global-import-clear-all.png') })
  const search = dialog.getByRole('searchbox', { name: 'Search by name' })
  const appFilter = dialog.getByRole('combobox', { name: 'Filter by source' })
  const statusFilter = dialog.getByRole('combobox', { name: 'Filter by status' })
  await search.fill(' SHARED ')
  await statusFilter.selectOption('importable')
  for (const source of ['codex', 'cursor', 'copilot-cli']) {
    await appFilter.selectOption(source)
    await expect(sharedCard).toHaveCount(1)
  }
  await shown.check()
  await search.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Import 1 item', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('search-combined.png') })
  await search.fill('no such item')
  await expect(dialog.getByText('No items match these filters.')).toBeVisible()
  await expect(dialog.locator('footer')).toContainText('1 hidden by filters')
  await page.screenshot({ path: testInfo.outputPath('search-empty.png') })
  await dialog.getByRole('button', { name: 'View selected' }).click()
  await expect(sharedCard).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to results' }).click()
  await expect(search).toHaveValue('no such item')
  await expect(appFilter).toHaveValue('copilot-cli')
  await expect(statusFilter).toHaveValue('importable')
  await dialog.getByRole('button', { name: 'Clear filters' }).click()
  await expect(search).toHaveValue('')
  await expect(selectAll).toBeChecked({ indeterminate: true })
  await selectAll.press('Space')
  await disabledAtSource.uncheck()
  await expect(dialog.getByRole('article', { name: 'repository-skill', exact: true })).toHaveCount(
    0,
  )
  await expect(dialog.getByRole('article', { name: 'cached-skill', exact: true })).toHaveCount(0)
  const copy = dialog.getByRole('checkbox', {
    name: 'Copy configured values to encrypted storage for Fixture source tools',
    exact: true,
  })
  await expect(copy).not.toBeChecked()
  await expect(
    dialog.getByRole('checkbox', {
      name: 'Copy configured values to encrypted storage for Needs review tools',
      exact: true,
    }),
  ).not.toBeChecked()
  expect(await dialog.innerText()).not.toContain('synthetic-imported-token')
  expect(await dialog.innerText()).not.toContain('synthetic-unselected-token')
  await copy.check()
  const service = dialog.getByRole('article', { name: 'Fixture source tools', exact: true })
  await expect(service.getByText('Required variables', { exact: true })).toHaveCount(0)
  await service.getByText('Details', { exact: true }).click()
  await expect(service.getByText('Required variables', { exact: true })).toBeVisible()
  await expect(service.getByText(working, { exact: true })).toBeVisible()
  await expect(service).not.toContainText('synthetic-imported-token')
  await service.getByText('Details', { exact: true }).click()
  await dialog.getByRole('checkbox', { name: 'Import VS input service', exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Back to sources', exact: true }).click()
  await expect(selectAll).toHaveCount(0)
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import VS input service', exact: true }),
  ).not.toBeChecked()
  await expect(copy).toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Import VS input service', exact: true }).check()
  await sharedCard.getByText('Details (3 files)', { exact: true }).click()
  await expect(sharedCard.getByText('references/notes.md', { exact: true })).toBeVisible()
  const dimensions = await body.evaluate((element) => ({
    width: element.closest('dialog')!.getBoundingClientRect().width,
    viewport: window.innerWidth,
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }))
  expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewport)
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1)
  await page.screenshot({ path: testInfo.outputPath('global-import-details.png') })
  await file(reference, 'The source changed during review.\n')
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(executed)).rejects.toMatchObject({ code: 'ENOENT' })
  await application.evaluate(({ ipcMain }, channel) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers')
    if (!(handlers instanceof Map)) throw new Error('Expected registered native IPC handlers.')
    const command = handlers.get(channel)
    if (typeof command !== 'function') throw new Error('Expected a command handler.')
    Reflect.set(globalThis, 'toolImportNativeCommand', command)
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, input) => {
      await new Promise<void>((resolve) =>
        Reflect.set(globalThis, 'toolImportReleaseCommand', resolve),
      )
      return command(event, input)
    })
  }, IPC.command)
  try {
    await dialog.getByRole('button', { name: 'Import 4 items', exact: true }).click()
    await expect(selectAll).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
    await expect(dialog).toHaveAttribute('closedby', 'none')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Importing...', exact: true })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('global-import-saving.png') })
    await application.evaluate(() => Reflect.get(globalThis, 'toolImportReleaseCommand')())
    await expect(
      dialog.getByRole('heading', { name: '4 items imported', exact: true }),
    ).toBeVisible()
    await expect(selectAll).toHaveCount(0)
  } finally {
    await application.evaluate(({ ipcMain }, channel) => {
      const release = Reflect.get(globalThis, 'toolImportReleaseCommand')
      if (typeof release === 'function') release()
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, Reflect.get(globalThis, 'toolImportNativeCommand'))
      Reflect.deleteProperty(globalThis, 'toolImportNativeCommand')
      Reflect.deleteProperty(globalThis, 'toolImportReleaseCommand')
    }, IPC.command)
  }
  const done = dialog.getByRole('button', { name: 'Done', exact: true })
  await expect(done).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('global-import-done.png') })
  await expect(dialog.getByText('1 Skill · 3 MCP servers · 0 skipped')).toBeVisible()
  await expect(dialog.getByText('Needs configuration (2)')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Configure VS input service' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Configure Needs review tools' }).click()
  const editor = settings
    .getByRole('article', { name: 'Needs review tools' })
    .locator('.plugin-credential-editor')
  await expect(editor.locator('input[type=password]').first()).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('global-import-configure.png') })
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await page.screenshot({ path: testInfo.outputPath('global-import-library.png') })
  let snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(snapshot.projects[0]!.team).toEqual(team)
  expect(snapshot.settings!.global.plugins).toHaveLength(4)
  const importedSkill = snapshot.settings!.global.plugins.find(
    (entry) => entry.plugin.name === 'shared-imported',
  )!.plugin
  if (importedSkill.type !== 'skill') throw new Error('Expected a Skill.')
  expect(importedSkill.directory).not.toBe(shared)
  expect(await readFile(join(importedSkill.directory, 'references', 'notes.md'), 'utf8')).toBe(
    'Approved supporting bytes.\n',
  )
  expect(await readFile(reference, 'utf8')).toBe('The source changed during review.\n')
  expect(await readFile(snapshot.settings!.globalPath, 'utf8')).not.toContain(
    'synthetic-imported-token',
  )
  const encrypted = await readFile(join(directory, 'data', 'plugins', 'credentials.json'), 'utf8')
  expect(encrypted).not.toContain('synthetic-imported-token')
  expect(encrypted).not.toContain('COHORT_TEST_UNCOPIED_TOKEN')
  const unconfigured = snapshot.settings!.global.plugins.find(
    (entry) => entry.plugin.name === 'Needs review tools',
  )!.plugin
  expect(snapshot.pluginChecks!.find((check) => check.id === unconfigured.id)?.status).toBe(
    'configuration-required',
  )
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(called)).rejects.toMatchObject({ code: 'ENOENT' })
  await settings
    .getByRole('button', { name: 'More actions for Fixture source tools', exact: true })
    .click()
  const serverActions = page.getByRole('dialog', {
    name: 'Actions for Fixture source tools',
    exact: true,
  })
  await expect(serverActions.getByText(/Start and check executes/)).toBeVisible()
  await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' })
  await serverActions.getByRole('button', { name: 'Start and check', exact: true }).click()
  await expect(
    settings
      .getByRole('article', { name: 'Fixture source tools', exact: true })
      .getByText('Connected · No tools called', { exact: true }),
  ).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('global-import-connected.png') })
  expect(await readFile(started, 'utf8')).toBe('started\n')
  expect(await realpath((await readFile(cwdLog, 'utf8')).trim())).toBe(await realpath(working))
  await expect(stat(called)).rejects.toMatchObject({ code: 'ENOENT' })
  await file(reference, 'Approved supporting bytes.\n')
  await setAppearance(page, 'light')
  await page.setViewportSize({ width: 900, height: 900 })
  ;({ settings, dialog } = await openImport(page))
  await page.screenshot({ path: testInfo.outputPath('global-import-sources-light.png') })
  await dialog.getByRole('button', { name: 'Source folders for GitHub Copilot / VS Code' }).hover()
  await expect(dialog.getByRole('tooltip').getByText(profileRoot, { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('global-import-vscode-folders-light.png') })
  await title.hover()
  await expect(dialog.getByRole('tooltip')).toBeHidden()
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import shared-imported', exact: true }),
  ).toBeDisabled()
  await expect(
    dialog
      .getByRole('article', { name: 'shared-imported', exact: true })
      .getByText('Already imported', { exact: true }),
  ).toBeVisible()
  const filter = dialog.getByRole('combobox', { name: 'Import capability type' })
  await filter.selectOption('skill')
  await expect(
    dialog.getByRole('checkbox', { name: 'Select all shown', exact: true }),
  ).toBeDisabled()
  await page.screenshot({
    path: testInfo.outputPath('global-import-select-all-disabled-light.png'),
  })
  await filter.selectOption('all')
  await page.screenshot({ path: testInfo.outputPath('global-import-items-light.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await file(reference, 'Changed supporting bytes.\n')
  config.mcpServers['Fixture source tools'].env.COHORT_TEST_TOOL_IMPORT_AUTH =
    'synthetic-rotated-token'
  await file(configPath, JSON.stringify(config))
  ;({ settings, dialog } = await openImport(page))
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import Fixture source tools', exact: true }),
  ).toBeDisabled()
  await expect(
    dialog
      .getByRole('article', { name: 'shared-imported', exact: true })
      .getByText('Changed / separate copy', { exact: true }),
  ).toBeVisible()
  const changed = dialog.getByRole('checkbox', { name: 'Import shared-imported', exact: true })
  await expect(changed).not.toBeChecked()
  await changed.check()
  await dialog.getByRole('button', { name: 'Import 1 item', exact: true }).click()
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  snapshot = await page.evaluate(() => window.cohort.bootstrap())
  expect(
    snapshot.settings!.global.plugins.filter((entry) => entry.plugin.name === 'shared-imported'),
  ).toHaveLength(2)
  expect(snapshot.projects[0]!.team).toEqual(team)
  expect(await readFile(join(importedSkill.directory, 'references', 'notes.md'), 'utf8')).toBe(
    'Approved supporting bytes.\n',
  )
  expect(await readFile(started, 'utf8')).toBe('started\n')
  await expect(stat(executed)).rejects.toMatchObject({ code: 'ENOENT' })
  await page.reload()
  await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP', exact: true }).click()
  await expect(settings.getByRole('article', { name: 'shared-imported', exact: true })).toHaveCount(
    2,
  )
  expect((await page.evaluate(() => window.cohort.bootstrap())).projects[0]!.team).toEqual(team)
  expect(errors).toEqual([])
})

for (const theme of ['light', 'dark'] as const) {
  test(`imports Cursor Skills and MCP together in ${theme}`, async ({
    application,
    directory,
  }, testInfo) => {
    const page = await application.firstWindow()
    const cursor = join(directory, 'home', '.cursor')
    await file(
      join(cursor, 'skills', 'release-review', 'SKILL.md'),
      '---\nname: release-review\ndescription: Review changes before publishing.\n---\nReview the patch.\n',
    )
    await file(
      join(cursor, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { url: 'https://example.invalid/mcp' } } }),
    )
    await setAppearance(page, theme)
    const { dialog } = await openImport(page, testInfo.outputPath('01-entry.png'))
    const group = dialog.getByRole('group', { name: 'Cursor', exact: true })
    await expect(group.getByRole('checkbox', { name: 'Cursor Skills' })).toBeChecked()
    await expect(group.getByRole('checkbox', { name: 'Cursor MCP' })).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('02-sources.png') })
    await dialog.getByRole('button', { name: 'Review items' }).click()
    for (const name of ['release-review', 'docs'])
      await expect(
        dialog.getByRole('checkbox', { name: `Import ${name}`, exact: true }),
      ).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('03-review.png') })
    await dialog.getByRole('button', { name: 'Import 2 items' }).click()
    await expect(dialog.getByRole('heading', { name: '2 items imported' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('04-result.png') })
  })
}

test('search across three apps imports only the four reviewed items out of 100', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  const home = join(directory, 'home')
  await file(
    join(home, '.claude', 'skills', 'release-review', 'SKILL.md'),
    '---\nname: release-review\ndescription: Review changes before publishing.\n---\nReview the patch.\n',
  )
  await file(join(home, '.codex', 'config.toml'), '[mcp_servers.docs]\ncommand="node"\n')
  const servers = Object.fromEntries(
    Array.from({ length: 98 }, (_, index) => [
      `service-${index}`,
      { command: 'node', args: [`service-${index}`] },
    ]),
  )
  await file(join(home, '.copilot', 'mcp-config.json'), JSON.stringify({ mcpServers: servers }))
  await setAppearance(page, 'light')
  const { dialog } = await openImport(page)
  await dialog.getByRole('button', { name: 'Review items' }).click()
  await expect(dialog.getByText('Showing 100 of 100')).toBeVisible()
  await dialog.getByRole('checkbox', { name: 'Select all', exact: true }).uncheck()
  const names = ['release-review', 'docs', 'service-35', 'service-90']
  const search = dialog.getByRole('searchbox')
  for (const name of names) {
    await search.fill(name)
    await dialog.getByRole('checkbox', { name: `Import ${name}`, exact: true }).check()
  }
  await expect(dialog.locator('footer')).toContainText('3 hidden by filters')
  await page.screenshot({ path: testInfo.outputPath('01-search-light.png') })
  await dialog.getByRole('button', { name: 'View selected' }).click()
  await expect(dialog.getByRole('article')).toHaveCount(4)
  await page.screenshot({ path: testInfo.outputPath('02-review-light.png') })
  await dialog.getByRole('button', { name: 'Import 4 items' }).click()
  await expect(dialog.getByRole('heading', { name: '4 items imported' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('03-result-light.png') })
  const saved = await page.evaluate(async () =>
    (await window.cohort.bootstrap()).settings!.global.plugins.map((entry) => entry.plugin.name),
  )
  expect(saved.sort()).toEqual(names.sort())
})

test('real desktop supports native manual selection and cancels read-only scans on close', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  await setAppearance(page, 'light')
  await page.setViewportSize({ width: 560, height: 760 })
  const manual = join(directory, 'manual', 'native-config.jsonc')
  await file(manual, '{// VS Code export\n"servers":{"Manual source":{"command":"node",},},}')
  const { settings, dialog } = await openImport(
    page,
    testInfo.outputPath('manual-import-entry-light.png'),
  )
  await clearSources(dialog)
  await expect(dialog.getByRole('button', { name: 'Review items', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('combobox', { name: 'Tool format', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('manual-import-browse-light.png') })
  await expect(dialog.getByText(/find your app/i)).toHaveCount(0)
  await nativeSelection(application, manual, () =>
    dialog.getByRole('button', { name: 'Choose MCP file', exact: true }).click(),
  )
  const selected = dialog
    .getByRole('group', { name: 'Manual sources', exact: true })
    .getByRole('checkbox', { name: 'Selected MCP file', exact: true })
  await expect(selected).toBeChecked()
  await expect(selected).toHaveAccessibleDescription('native-config.jsonc')
  await expect(dialog.getByRole('button', { name: 'Review items', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('manual-import-source-light.png') })
  await dialog.getByRole('button', { name: 'Source folders for Manual sources' }).click()
  await expect(
    dialog.getByRole('tooltip').getByText(dirname(manual), { exact: true }),
  ).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('manual-import-folder-light.png') })
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('tooltip')).toBeHidden()
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import Manual source', exact: true }),
  ).toBeChecked()
  await expect(dialog.getByRole('article', { name: 'Manual source', exact: true })).toContainText(
    'GitHub Copilot / VS Code',
  )
  await expect(dialog.getByRole('button', { name: 'Import 1 item', exact: true })).toBeEnabled()
  await page.screenshot({
    path: testInfo.outputPath('manual-import-review-light.png'),
    animations: 'disabled',
  })
  await dialog.getByRole('button', { name: 'Back to sources', exact: true }).click()
  const original = await readFile(manual, 'utf8')
  await file(
    manual,
    JSON.stringify({
      servers: {
        'Manual source': { command: 'node', env: { MISSING_REVIEW_VALUE: '${input:token}' } },
      },
      inputs: [{ id: 'token', type: 'promptString', password: true }],
    }),
  )
  await dialog.getByRole('button', { name: 'Review items' }).click()
  await expect(
    dialog
      .getByRole('article', { name: 'Manual source' })
      .getByText('Needs configuration', { exact: true }),
  ).toBeVisible()
  await expect(
    dialog.getByRole('checkbox', { name: 'Import Manual source', exact: true }),
  ).not.toBeChecked()
  await dialog.getByRole('button', { name: 'Back to sources' }).click()
  await file(manual, original)
  const unsupported = join(dirname(manual), 'unrelated.json')
  await file(unsupported, '{"otherSettings":true}')
  await nativeSelection(application, unsupported, () =>
    dialog.getByRole('button', { name: 'Choose MCP file', exact: true }).click(),
  )
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(dialog.getByText(/unrelated\.json: No MCP section found\./)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Import 1 item', exact: true })).toBeEnabled()
  await page.screenshot({
    path: testInfo.outputPath('manual-import-unrecognized-light.png'),
    animations: 'disabled',
  })
  await dialog.getByRole('button', { name: 'Back to sources', exact: true }).click()
  await application.evaluate(({ ipcMain }, channels) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers')
    if (!(handlers instanceof Map)) throw new Error('Expected registered native IPC handlers.')
    const preview = handlers.get(channels.previewToolImport)
    const cancel = handlers.get(channels.cancelToolImport)
    if (typeof preview !== 'function' || typeof cancel !== 'function')
      throw new Error('Expected tool import handlers.')
    Reflect.set(globalThis, 'toolImportNativePreview', preview)
    Reflect.set(globalThis, 'toolImportNativeCancel', cancel)
    Reflect.set(globalThis, 'toolImportCancelledRequests', [])
    ipcMain.removeHandler(channels.previewToolImport)
    ipcMain.removeHandler(channels.cancelToolImport)
    ipcMain.handle(
      channels.previewToolImport,
      () =>
        new Promise((_resolve, reject) => {
          Reflect.set(globalThis, 'toolImportCancelPending', () =>
            reject(new Error('AbortError: read-only scan aborted')),
          )
        }),
    )
    ipcMain.handle(channels.cancelToolImport, async (event, id) => {
      Reflect.get(globalThis, 'toolImportCancelledRequests').push(id)
      Reflect.get(globalThis, 'toolImportCancelPending')()
      return cancel(event, id)
    })
  }, IPC)
  try {
    await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
    await expect(dialog.getByText('Reading selected sources...', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('manual-import-reading-light.png') })
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect
      .poll(() =>
        application.evaluate(() => Reflect.get(globalThis, 'toolImportCancelledRequests').length),
      )
      .toBe(1)
    await expect(
      settings.getByRole('button', { name: 'Import from tools', exact: true }),
    ).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('manual-import-cancelled-light.png') })
    expect(
      (await page.evaluate(() => window.cohort.bootstrap())).settings!.global.plugins,
    ).toHaveLength(0)
  } finally {
    await application.evaluate(({ ipcMain }, channels) => {
      ipcMain.removeHandler(channels.previewToolImport)
      ipcMain.removeHandler(channels.cancelToolImport)
      ipcMain.handle(channels.previewToolImport, Reflect.get(globalThis, 'toolImportNativePreview'))
      ipcMain.handle(channels.cancelToolImport, Reflect.get(globalThis, 'toolImportNativeCancel'))
      for (const name of [
        'toolImportCancelledRequests',
        'toolImportCancelPending',
        'toolImportNativePreview',
        'toolImportNativeCancel',
      ])
        Reflect.deleteProperty(globalThis, name)
    }, IPC)
  }
  await openImport(page)
  await clearSources(dialog)
  await nativeSelection(application, manual, () =>
    dialog.getByRole('button', { name: 'Choose MCP file', exact: true }).click(),
  )
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await dialog.getByRole('button', { name: 'Import 1 item', exact: true }).click()
  await expect(dialog.getByRole('heading', { name: '1 item imported', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('manual-import-done-light.png') })
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toBeHidden()
  await settings.getByRole('tab', { name: /^MCP Servers/ }).click()
  await expect(settings.getByRole('article', { name: 'Manual source', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 960, height: 760 })
  await page.screenshot({ path: testInfo.outputPath('manual-import-library-light.png') })
})

test('library Skill imports preselect eligible items and preserve explicit deselection', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  await setAppearance(page, 'light')
  await mkdir(join(directory, 'home', '.claude', 'skills'), { recursive: true })
  const description = 'Review the release notes and confirm the version number before publishing. '
    .repeat(8)
    .trim()
  for (const name of ['release-notes', 'review-changes']) {
    await file(
      join(directory, 'home', '.agents', 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${description}\n---\nInstructions.\n`,
    )
  }
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: 'Skills & MCP' }).click()
  await settings.getByRole('button', { name: 'Add Skill', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Add Skill' })
    .getByRole('button', { name: 'Import from tools…' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Import Skills', exact: true })
  const review = dialog.getByRole('button', { name: 'Review items' })
  await expect(review).toBeEnabled()
  await expect(dialog.getByRole('button', { name: 'Choose MCP file' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('01-skill-sources.png') })
  await review.click()
  await expect(dialog.getByRole('checkbox', { name: 'Select all', exact: true })).toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Import 2 items' })).toBeEnabled()
  const card = dialog.getByRole('article', { name: 'release-notes' })
  const text = card.getByText(description, { exact: true })
  await expect.poll(() => text.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('02-preselected.png') })
  await card.getByText(/^Details/).click()
  await expect.poll(() => text.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('03-expanded.png') })
  const selected = card.getByRole('checkbox')
  await selected.uncheck()
  await dialog.getByRole('button', { name: 'Back to sources' }).click()
  const shared = dialog.getByRole('checkbox', { name: 'Shared Skills', exact: true })
  for (const source of await shared.all()) await source.uncheck()
  await review.click()
  await expect(dialog.getByText('No items found in the selected sources.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to sources' }).click()
  await shared.first().check()
  await review.click()
  await expect(selected).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Import 1 item' })).toBeEnabled()
})

test('manual Skill snapshots retain review filters and source selections across step boundaries', async ({
  application,
  directory,
}, testInfo) => {
  const page = await application.firstWindow()
  await setAppearance(page, 'dark')
  const source = join(directory, 'manual', 'review-fixture')
  await file(
    join(source, 'SKILL.md'),
    '---\nname: review-fixture\ndescription: Review state fixture.\n---\nRead the local reference.\n',
  )
  await file(join(source, 'references', 'notes.txt'), 'Approved local reference.\n')
  const { settings, dialog } = await openImport(page, testInfo.outputPath('skill-import-entry.png'))
  await clearSources(dialog)
  await expect(dialog.getByRole('button', { name: 'Review items', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('combobox', { name: 'Tool format', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('skill-import-browse.png') })
  await nativeSelection(application, source, () =>
    dialog.getByRole('button', { name: 'Choose Skill folder', exact: true }).click(),
  )
  await expect(dialog.locator('input[name="sourceLocations"]:checked')).toHaveCount(1)
  const selected = dialog
    .getByRole('group', { name: 'Manual sources', exact: true })
    .getByRole('checkbox', { name: 'Selected Skill directory', exact: true })
  await expect(selected).toBeChecked()
  await expect(selected).toHaveAccessibleDescription('review-fixture')
  await page.screenshot({ path: testInfo.outputPath('skill-import-source.png') })
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  const candidate = dialog.getByRole('article', { name: 'review-fixture', exact: true })
  await expect(
    candidate.getByRole('checkbox', { name: 'Import review-fixture', exact: true }),
  ).toBeChecked()
  await page.screenshot({
    path: testInfo.outputPath('skill-import-review.png'),
    animations: 'disabled',
  })
  await expect(candidate.getByText('references/notes.txt', { exact: true })).toHaveCount(0)
  await candidate.getByText('Details (2 files)', { exact: true }).click()
  await expect(candidate.getByText('references/notes.txt', { exact: true })).toBeVisible()
  const filter = dialog.getByRole('combobox', { name: 'Import capability type', exact: true })
  await filter.selectOption('mcp')
  await expect(candidate).toHaveCount(0)
  await expect(dialog.getByText('No items match these filters.', { exact: true })).toBeVisible()
  await filter.selectOption('skill')
  await dialog.getByRole('button', { name: 'Back to sources', exact: true }).click()
  await expect(dialog.locator('input[name="sourceLocations"]:checked')).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Review items', exact: true }).click()
  await expect(filter).toHaveValue('skill')
  await expect(
    candidate.getByRole('checkbox', { name: 'Import review-fixture', exact: true }),
  ).toBeChecked()
  await dialog.getByRole('button', { name: 'Import 1 item', exact: true }).click()
  await expect(dialog.getByRole('heading', { name: '1 item imported', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('skill-import-done.png') })
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(settings.getByRole('article', { name: 'review-fixture', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('skill-import-library.png') })
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const imported = snapshot.settings!.global.plugins.find(
    (entry) => entry.plugin.name === 'review-fixture',
  )!.plugin
  if (imported.type !== 'skill') throw new Error('Expected the imported Skill snapshot.')
  expect(imported.directory).not.toBe(source)
  expect(await readFile(join(imported.directory, 'references', 'notes.txt'), 'utf8')).toBe(
    'Approved local reference.\n',
  )
})
