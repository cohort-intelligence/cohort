import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'
import { testCredentialCipher } from '../../support/credential-cipher'
import { defaultToolSettings } from '../../../src/shared/tool-settings'
import { pluginVersionLabel, type McpPlugin } from '../../../src/shared/plugin-library'
import { pluginProviderId } from '../../../src/main/tools/mcp/plugin-provider'
import { toolProjectId, toolSessionId } from '../../../src/main/storage/paths'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolGrantStore } from '../../../src/main/tools/storage/grants'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { fixtureTool } from '../tools/test-support'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { deferred } from './controller-fixture'
import { workspacePluginCheck } from '../../../src/main/workspace/plugin-lifecycle'
import * as skillImporter from '../../../src/main/plugins/skill-importer'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.restoreAllMocks()
})

async function fixture() {
  const root = await temporaryDirectory()
  const library = new PluginLibrary(root, undefined, testCredentialCipher())
  const controller = new WorkspaceController(root, undefined, undefined, library)
  controllers.push(controller)
  await controller.initialize()
  const project = (await controller.openProject(await makeRepository())).projects[0]!
  const team = structuredClone(project.team)
  team.members.push({
    id: 'reviewer',
    name: 'Reviewer',
    prompt: 'Review carefully.',
    model: null,
    plugins: [],
  })
  await controller.command({ type: 'save-team', projectId: project.id, team })
  return { root, library, controller, project: controller.snapshot().projects[0]! }
}

function manifest(name: string, version?: string) {
  return `---\nname: ${name}\ndescription: Skill instructions.\n${version ? `version: fallback\nmetadata:\n  version: "${version}"\n` : ''}---\nBody.\n`
}

async function importSkill(controller: WorkspaceController, source: string) {
  const preview = await controller.previewSkills({ type: 'local', value: source })
  const snapshot = await controller.command({
    type: 'import-skills',
    previewId: preview.id,
    selected: [preview.skills[0]!.id],
  })
  const entry = snapshot.settings!.global.plugins.at(-1)!
  if (entry.plugin.type !== 'skill') throw new Error('Expected the imported Skill.')
  return { ...entry, plugin: entry.plugin }
}

function mcp(): McpPlugin {
  return {
    id: randomUUID(),
    name: 'Third-party tools',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://example.invalid/mcp',
    command: '',
    args: [],
    environment: [],
  }
}

describe('Plugin library Workspace integration', () => {
  it('returns exact import IDs and assigns a batch atomically to only the original Agent without connecting', async () => {
    const f = await fixture()
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    const first = mcp()
    const second = { ...mcp(), name: 'Second service' }
    const requestId = randomUUID()
    const added = await f.controller.command({
      type: 'add-mcp-plugins',
      requestId,
      plugins: [
        { plugin: first, credentials: {} },
        { plugin: second, credentials: {} },
      ],
    })
    expect(added.pluginImportResult).toEqual({ requestId, pluginIds: [first.id, second.id] })
    expect(added.projects[0]!.team).toEqual(f.project.team)
    await expect(
      f.controller.command({
        type: 'use-library-plugins',
        ids: [first.id, 'missing'],
        target: { projectId: f.project.id, memberId: 'reviewer' },
      }),
    ).rejects.toThrow('no longer exists')
    expect(f.controller.snapshot().projects[0]!.team).toEqual(f.project.team)
    const assigned = await f.controller.command({
      type: 'use-library-plugins',
      ids: [first.id, second.id],
      target: { projectId: f.project.id, memberId: 'reviewer' },
    })
    expect(assigned.projects[0]!.team.members[0]).toEqual(f.project.team.members[0])
    expect(assigned.projects[0]!.team.members[1]!.plugins).toEqual([first.id, second.id])
    expect(assigned.projects[0]!.team.defaults).toEqual(f.project.team.defaults)
    expect(assigned.settings!.global.plugins).toHaveLength(2)
    expect(check).not.toHaveBeenCalled()
    expect(await readFile(join(f.root, 'workspace.json'), 'utf8')).not.toContain(
      'pluginImportResult',
    )
  })

  it('assigns a mixed Team and library batch in one save, or rejects it without partial changes', async () => {
    const f = await fixture()
    const fromTeam = { ...mcp(), name: 'Team service' }
    const fromLibrary = { ...mcp(), name: 'Library service' }
    const disabled = { ...mcp(), name: 'Disabled service', enabled: false }
    const conflict = { ...mcp(), name: 'Conflicting service' }
    const team = structuredClone(f.project.team)
    team.plugins.push(fromTeam, disabled, { ...conflict, url: 'https://other.example.invalid/mcp' })
    team.defaults.plugins = [fromTeam.id]
    team.members[1]!.excludedPlugins = [fromTeam.id]
    await f.controller.command({
      type: 'save-team',
      projectId: f.project.id,
      team,
      acknowledgePluginRisk: true,
    })
    await f.controller.command({
      type: 'add-mcp-plugins',
      plugins: [fromLibrary, conflict].map((plugin) => ({ plugin, credentials: {} })),
    })
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    const save = vi.spyOn(SettingsStore.prototype, 'saveRepository')
    const target = { projectId: f.project.id, memberId: 'reviewer' }
    const before = f.controller.snapshot()
    for (const [invalidId, message] of [
      ['removed', 'no longer exists in the Team or library'],
      [disabled.id, 'disabled in the Team'],
      [conflict.id, 'different definition'],
    ] as const) {
      await expect(
        f.controller.command({
          type: 'use-agent-plugins',
          ids: [fromTeam.id, fromLibrary.id, invalidId],
          target,
        }),
      ).rejects.toThrow(message)
      expect(f.controller.snapshot().projects[0]!.team).toEqual(before.projects[0]!.team)
    }
    expect(save).not.toHaveBeenCalled()

    const assigned = await f.controller.command({
      type: 'use-agent-plugins',
      ids: [fromTeam.id, fromLibrary.id],
      target,
    })
    const saved = assigned.projects[0]!.team
    expect(saved.members[1]).toMatchObject({ plugins: [fromLibrary.id], excludedPlugins: [] })
    expect(saved.members[0]).toEqual(team.members[0])
    expect(saved.defaults).toEqual(team.defaults)
    expect(saved.tools).toEqual(team.tools)
    expect(saved.plugins).toEqual([...team.plugins, fromLibrary])
    expect(assigned.settings!.global.plugins).toEqual(before.settings!.global.plugins)
    expect(save).toHaveBeenCalledTimes(1)
    expect(check).not.toHaveBeenCalled()
  })

  it('refuses to persist credentials when resetting an affected discussion to Manual fails', async () => {
    const f = await fixture()
    const plugin = { ...mcp(), environment: ['AUTH'], headerEnvironment: { Authorization: 'AUTH' } }
    await f.controller.command({
      type: 'add-mcp-plugins',
      plugins: [{ plugin, credentials: {} }],
      target: { projectId: f.project.id, memberId: 'coordinator' },
    })
    await f.controller.command({ type: 'create-discussion', projectId: f.project.id })
    const discussionId = f.controller
      .snapshot()
      .discussions.find((discussion) => discussion.projectId === f.project.id)!.id
    await f.controller.command({ type: 'set-tool-mode', discussionId, mode: 'allow_all' })
    const save = vi.spyOn(PluginLibrary.prototype, 'saveCredentials').mockResolvedValue(undefined)
    vi.spyOn(ToolGrantStore.prototype, 'setMode').mockRejectedValueOnce(
      new Error('Mode write refused'),
    )
    await expect(
      f.controller.command({
        type: 'save-plugin-credentials',
        id: plugin.id,
        expected: plugin,
        credentials: { AUTH: 'synthetic-unwritten-credential' },
        clear: [],
      }),
    ).rejects.toThrow('Mode write refused')
    expect(save).not.toHaveBeenCalled()
  })

  it('checks library state before Team copies and distinguishes one Agent losing access', async () => {
    const { controller, project } = await fixture()
    const plugin = mcp()
    const target = { projectId: project.id, memberId: 'coordinator' }
    await controller.command({ type: 'add-mcp-plugins', plugins: [{ plugin, credentials: {} }] })
    await controller.command({ type: 'use-library-plugin', id: plugin.id, target })
    const check = (memberId: string) =>
      workspacePluginCheck(
        () => controller.snapshot().settings!.global,
        () => controller.snapshot().projects[0],
        memberId,
      )
    const current = check(target.memberId)
    expect(current(plugin)).toBeUndefined()
    expect(check('reviewer')(plugin)).toBe('unassigned')
    await controller.command({ type: 'set-library-plugin-enabled', id: plugin.id, enabled: false })
    expect(current(plugin)).toBe('disabled')
    await controller.command({ type: 'set-library-plugin-enabled', id: plugin.id, enabled: true })
    expect(current(plugin)).toBeUndefined()
    await controller.command({ type: 'remove-library-plugin', id: plugin.id })
    expect(current(plugin)).toBe('removed')
  })

  it('defers physical removal until the final active Skill read finishes', async () => {
    const f = await fixture()
    const source = await temporaryDirectory()
    await writeFile(join(source, 'SKILL.md'), manifest('busy'))
    const { plugin } = await importSkill(f.controller, source)
    const first = deferred()
    const second = deferred()
    const inspect = vi.spyOn(skillImporter, 'inspectSkill')
    for (const gate of [first, second])
      inspect.mockImplementationOnce(async () => {
        await gate.promise
        return { name: 'busy', description: 'Skill instructions.' }
      })
    const reads = [first, second].map(() =>
      f.controller.checkPlugin({ plugin }).catch((error: unknown) => error),
    )
    try {
      await f.controller.command({ type: 'remove-library-plugin', id: plugin.id })
      expect(f.controller.snapshot().settings!.global.plugins).toEqual([])
      first.resolve()
      expect(await reads[0]).toBeInstanceOf(Error)
      expect((await stat(plugin.directory)).isDirectory()).toBe(true)
    } finally {
      first.resolve()
      second.resolve()
      await Promise.all(reads)
    }
    await f.controller.shutdown()
    await expect(stat(plugin.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('resumes interrupted Skill cleanup and removes inherited references on restart', async () => {
    const f = await fixture()
    const source = await temporaryDirectory()
    await writeFile(join(source, 'SKILL.md'), manifest('restart'))
    const { plugin } = await importSkill(f.controller, source)
    const team = structuredClone(f.project.team)
    team.plugins.push(plugin)
    team.defaults.plugins.push(plugin.id)
    team.members[1]!.excludedPlugins = [plugin.id]
    await f.controller.command({
      type: 'save-team',
      projectId: f.project.id,
      team,
      acknowledgePluginRisk: true,
    })
    await f.controller.shutdown()
    await f.library.remove(plugin.id)
    expect((await stat(plugin.directory)).isDirectory()).toBe(true)
    const restored = new WorkspaceController(f.root)
    controllers.push(restored)
    const snapshot = await restored.initialize()
    expect(snapshot.projects[0]!.team.defaults.plugins).toEqual([])
    expect(snapshot.projects[0]!.team.members[1]!.excludedPlugins).toEqual([])
    await expect(stat(plugin.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(source, 'SKILL.md'), 'utf8')).toContain('restart')
  })

  it('imports Skills for one Agent, preserves default assignments and permissions, and survives restart', async () => {
    const f = await fixture()
    const source = await temporaryDirectory()
    await mkdir(join(source, 'scripts'))
    await writeFile(
      join(source, 'SKILL.md'),
      '---\nname: fixture\ndescription: Project-specific instructions.\n---\nInstructions.\n',
    )
    await writeFile(join(source, 'scripts', 'check.mjs'), 'throw new Error("do not run")\n')
    const preview = await f.controller.previewSkills({ type: 'local', value: source })
    const snapshot = await f.controller.command({
      type: 'import-skills',
      previewId: preview.id,
      selected: [preview.skills[0]!.id],
      target: { projectId: f.project.id, memberId: 'coordinator' },
    })
    const entry = snapshot.settings!.global.plugins[0]!
    expect(snapshot.projects[0]!.team.members[0]!.plugins).toEqual([entry.plugin.id])
    expect(snapshot.projects[0]!.team.members[1]!.plugins).toEqual([])
    expect(snapshot.projects[0]!.team.defaults.plugins).toEqual([])
    expect(snapshot.projects[0]!.team.tools ?? defaultToolSettings()).toEqual(
      f.project.team.tools ?? defaultToolSettings(),
    )
    expect(entry.plugin.type).toBe('skill')
    await f.controller.shutdown()
    const restored = new WorkspaceController(f.root)
    controllers.push(restored)
    const next = await restored.initialize()
    expect(next.settings!.global.plugins).toEqual([entry])
    expect(next.projects[0]!.team).toEqual(snapshot.projects[0]!.team)
    expect(JSON.parse(await readFile(join(f.root, 'workspace.json'), 'utf8')).version).toBe(2)
    const disabled = await restored.command({
      type: 'set-library-plugin-enabled',
      id: entry.plugin.id,
      enabled: false,
    })
    expect(disabled.projects[0]!.team.members[0]!.plugins).toEqual([entry.plugin.id])
    expect(disabled.settings!.global.plugins[0]!.plugin.enabled).toBe(false)
    const removed = await restored.command({ type: 'remove-library-plugin', id: entry.plugin.id })
    expect(removed.projects[0]!.team.plugins).toEqual([])
    expect(removed.projects[0]!.team.members[0]!.plugins).toEqual([])
    const stale = structuredClone(next.projects[0]!.team)
    stale.members[0]!.prompt = 'Edited before removal'
    await restored.command({
      type: 'save-team',
      projectId: f.project.id,
      team: stale,
      acknowledgePluginRisk: true,
    })
    expect((await f.library.settingsStore.repository(f.project.id)).team.members[0]).toMatchObject({
      plugins: [],
      prompt: 'Edited before removal',
    })
    if (entry.plugin.type !== 'skill') throw new Error('Expected Skill.')
    await expect(stat(entry.plugin.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(source, 'SKILL.md'), 'utf8')).toContain('fixture')
  })

  it('adds MCP definitions without connecting, discovers on explicit check, and assigns only the chosen Agent', async () => {
    const f = await fixture()
    const connect = vi
      .spyOn(ToolServices.prototype, 'checkPlugin')
      .mockResolvedValue({ tools: [fixtureTool({ defaultPermission: 'ask' })] })
    const plugin = mcp()
    const added = await f.controller.command({
      type: 'add-mcp-plugins',
      plugins: [{ plugin, credentials: {} }],
    })
    expect(connect).not.toHaveBeenCalled()
    expect(added.projects[0]!.team.plugins).toEqual([])
    expect(added.settings!.global.plugins).toHaveLength(1)
    expect((await f.controller.checkPlugin({ plugin })).status).toBe('ready')
    expect(connect).toHaveBeenCalledOnce()
    const assigned = await f.controller.command({
      type: 'use-library-plugin',
      id: plugin.id,
      target: { projectId: f.project.id, memberId: 'reviewer' },
    })
    expect(assigned.projects[0]!.team.members[0]!.plugins).toEqual([])
    expect(assigned.projects[0]!.team.members[1]!.plugins).toEqual([plugin.id])
    expect(assigned.projects[0]!.team.defaults.plugins).toEqual([])
  })

  it.each(['claude-code', 'codex'] as const)(
    'imports and assigns a Skill to a %s Agent without assigning it to teammates',
    async (harness) => {
      const f = await fixture()
      const team = structuredClone(f.project.team)
      team.members[1]!.provider = { type: harness }
      team.members[1]!.model = 'claude-fixture'
      await f.controller.command({ type: 'save-team', projectId: f.project.id, team })
      const source = await temporaryDirectory()
      await writeFile(
        join(source, 'SKILL.md'),
        '---\nname: skill\ndescription: Skill instructions.\n---\nBody.\n',
      )
      const preview = await f.controller.previewSkills({ type: 'local', value: source })
      const added = await f.controller.command({
        type: 'import-skills',
        previewId: preview.id,
        selected: [preview.skills[0]!.id],
        target: { projectId: f.project.id, memberId: 'reviewer' },
      })
      expect(added.settings!.global.plugins).toHaveLength(1)
      expect(added.projects[0]!.team.members[1]!.plugins).toEqual([
        added.settings!.global.plugins[0]!.plugin.id,
      ])
      expect(added.projects[0]!.team.members[0]!.plugins).toEqual([])
    },
  )

  it('returns failure-shaped diagnostics for missing dependencies and credentials', async () => {
    const f = await fixture()
    const plugin = {
      ...mcp(),
      transport: 'stdio' as const,
      command: 'cohort-nonexistent-mcp-command',
      url: '',
    }
    const check = await f.controller.checkPlugin({ plugin })
    expect(check.status).toBe('missing-dependency')
    expect(check.tools).toEqual([])
    const missing = await f.controller.checkPlugin({
      plugin: {
        ...mcp(),
        headerEnvironment: { Authorization: 'COHORT_MISSING_PLUGIN_AUTH_12345' },
      },
    })
    expect(missing.status).toBe('configuration-required')
    expect(missing.message).toContain('COHORT_MISSING_PLUGIN_AUTH_12345')
  })

  it('updates the exact reviewed Skill files at the same path and preserves Agent selections', async () => {
    const f = await fixture()
    const repository = await makeRepository()
    const source = join(repository, 'skills', 'review')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'SKILL.md'), manifest('tracked-review'))
    await testGit(repository, 'add', '.')
    await testGit(
      repository,
      '-c',
      'user.name=Cohort Tests',
      '-c',
      'user.email=tests@example.invalid',
      'commit',
      '-m',
      'Add Skill fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
    )
    const commit = await testGit(repository, 'rev-parse', 'HEAD')
    const installed = await importSkill(f.controller, source)
    const { plugin } = installed
    expect(installed.source.revision).toBe(commit)
    expect(pluginVersionLabel(installed)).toBe(commit.slice(0, 5))
    const assigned = await f.controller.command({
      type: 'use-library-plugin',
      id: plugin.id,
      target: { projectId: f.project.id, memberId: 'reviewer' },
    })
    await writeFile(join(source, 'SKILL.md'), manifest('tracked-review', '2.1.0'))
    const id = randomUUID()
    const review = await f.controller.previewPluginUpdates({ id, pluginId: plugin.id })
    expect(review).toEqual([
      expect.objectContaining({
        status: 'ready',
        currentVersion: commit.slice(0, 5),
        nextVersion: '2.1.0',
        affected: [`${f.project.name} / Reviewer`],
        changes: ['Changed: SKILL.md'],
      }),
    ])
    await writeFile(join(source, 'SKILL.md'), manifest('tracked-review', '3.0.0'))
    expect(await readFile(join(plugin.directory, 'SKILL.md'), 'utf8')).toBe(
      manifest('tracked-review'),
    )
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      { id: plugin.id, status: 'updated' },
    ])
    const saved = await f.library.settingsStore.global()
    expect(saved.plugins[0]).toMatchObject({ plugin, version: '2.1.0' })
    expect(saved.plugins[0]!.source.revision).toBeUndefined()
    expect(f.controller.snapshot().projects[0]!.team).toEqual(assigned.projects[0]!.team)
    expect(await readFile(join(plugin.directory, 'SKILL.md'), 'utf8')).toBe(
      manifest('tracked-review', '2.1.0'),
    )
    await expect(f.controller.applyPluginUpdates(id)).rejects.toThrow('no longer available')
  })

  it('isolates batch failures, restores files on a save failure, and refuses stale installed files on retry', async () => {
    const f = await fixture()
    const inputs = await Promise.all(
      ['retry-skill', 'updated-skill', 'missing-skill'].map(async (name) => {
        const directory = await temporaryDirectory()
        const path = join(directory, 'SKILL.md')
        await writeFile(path, manifest(name, '1.0.0'))
        return { name, directory, path }
      }),
    )
    const entries = []
    for (const { directory } of inputs) entries.push(await importSkill(f.controller, directory))
    const [retry, updated, missing] = entries
    await writeFile(inputs[0]!.path, manifest('retry-skill', '2.0.0'))
    const revised = manifest('updated-skill', '2.0.0').replace(
      'Skill instructions.',
      'New purpose.',
    )
    await writeFile(inputs[1]!.path, revised)
    await unlink(inputs[2]!.path)
    const id = randomUUID()
    const preview = await f.controller.previewPluginUpdates({ id })
    expect(preview.map(({ id, status }) => [id, status])).toEqual([
      [retry!.plugin.id, 'ready'],
      [updated!.plugin.id, 'ready'],
      [missing!.plugin.id, 'failed'],
    ])
    vi.spyOn(f.library.settingsStore, 'updateGlobal').mockRejectedValueOnce(
      new Error('Fixture disk failure'),
    )
    const results = await f.controller.applyPluginUpdates(id)
    expect(results).toMatchObject([
      { id: retry!.plugin.id, status: 'failed', message: 'Fixture disk failure' },
      { id: updated!.plugin.id, status: 'updated' },
    ])
    const installed = join(retry!.plugin.directory, 'SKILL.md')
    expect(await readFile(installed, 'utf8')).toBe(manifest('retry-skill', '1.0.0'))
    expect(await readFile(join(updated!.plugin.directory, 'SKILL.md'), 'utf8')).toBe(revised)
    const library = f.controller.snapshot().settings!.global.plugins
    expect(library.find((entry) => entry.plugin.id === updated!.plugin.id)?.skillDescription).toBe(
      'New purpose.',
    )
    await writeFile(installed, manifest('retry-skill', '1.0.1'))
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      {
        id: retry!.plugin.id,
        status: 'failed',
        message: expect.stringContaining('changed after review'),
      },
    ])
    await writeFile(installed, manifest('retry-skill', '1.0.0'))
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      { id: retry!.plugin.id, status: 'updated' },
    ])
    expect(await readFile(installed, 'utf8')).toBe(manifest('retry-skill', '2.0.0'))
  })

  it('checks a changed MCP definition individually, clearing old grants and credentials without touching custom Teams', async () => {
    const f = await fixture()
    const connect = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    const oldAddress = 'https://old.example.invalid/mcp'
    const newAddress = 'https://new.example.invalid/mcp'
    const config = join(f.root, 'mcp.json')
    const writeConfig = (url: string, token: string) =>
      writeFile(
        config,
        JSON.stringify({
          mcpServers: { 'Native tools': { url, headers: { Authorization: `Bearer ${token}` } } },
        }),
      )
    await writeConfig(oldAddress, 'synthetic-import-value')
    const source = await f.controller.registerToolImportSource({ kind: 'mcp' }, config)
    const scanned = await f.controller.previewToolImport({
      requestId: randomUUID(),
      sourceIds: [source.id],
    })
    const target = { projectId: f.project.id, memberId: 'reviewer' }
    const imported = await f.controller.command({
      type: 'import-tool-capabilities',
      previewId: scanned.id,
      selected: [scanned.candidates[0]!.id],
      copyConfiguredValues: [scanned.candidates[0]!.id],
    })
    const previous = imported.settings!.global.plugins[0]!.plugin
    if (previous.type !== 'mcp') throw new Error('Expected an MCP service.')
    await f.controller.command({ type: 'use-library-plugin', id: previous.id, target })
    const followTeam = structuredClone(f.controller.team(f.project.id))
    followTeam.plugins[0]!.name = 'Local label'
    const toolId = `${pluginProviderId(previous.id)}/lookup`
    followTeam.tools = { ...defaultToolSettings(), permissions: { [toolId]: 'auto' } }
    await f.controller.command({
      type: 'save-team',
      projectId: f.project.id,
      team: followTeam,
      acknowledgePluginRisk: true,
    })
    await f.controller.command({ type: 'create-discussion', projectId: f.project.id })
    const discussionId = f.controller
      .snapshot()
      .discussions.find(({ projectId }) => projectId === f.project.id)!.id
    await f.controller.command({ type: 'set-tool-mode', discussionId, mode: 'allow_all' })
    const grants = new ToolGrantStore(f.library.settingsStore.paths)
    const scopes = [toolProjectId(f.project.id), toolSessionId(f.project.id, discussionId)]
    for (const scope of scopes) {
      const { revision } = await grants.read(scope)
      expect(await grants.approve(scope, toolId, 'previous-binding', revision)).toBe(true)
    }

    const other = (await f.controller.openProject(await makeRepository())).projects.find(
      ({ id }) => id !== f.project.id,
    )!
    const custom = f.controller.team(other.id)
    custom.plugins = [{ ...previous, url: 'https://custom.example.invalid/mcp' }]
    custom.tools = followTeam.tools
    await f.controller.command({
      type: 'save-team',
      projectId: other.id,
      team: custom,
      acknowledgePluginRisk: true,
    })
    await writeConfig(newAddress, 'synthetic-new-source-value')
    expect(await f.controller.previewPluginUpdates({ id: randomUUID() })).toMatchObject([
      { status: 'skipped', message: expect.stringContaining('individually') },
    ])
    const id = randomUUID()
    const review = await f.controller.previewPluginUpdates({ id, pluginId: previous.id })
    expect(review).toMatchObject([
      {
        status: 'ready',
        connectionChanged: true,
        changes: [`New service address: ${newAddress}`],
        preserved: [other.name],
        affected: [`${f.project.name} / Reviewer`],
      },
    ])
    expect(JSON.stringify(review)).not.toContain('synthetic-')
    expect(Object.values(await f.library.environment(previous.id, previous))).toContain(
      'Bearer synthetic-import-value',
    )
    vi.spyOn(f.library.settingsStore, 'updateGlobal').mockRejectedValueOnce(
      new Error('Fixture disk failure'),
    )
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      { status: 'failed', message: expect.stringContaining('Fixture disk failure') },
    ])
    expect(f.controller.team(f.project.id)).toEqual(followTeam)
    expect(Object.values(await f.library.environment(previous.id, previous))).toContain(
      'Bearer synthetic-import-value',
    )
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      { status: 'updated' },
    ])
    expect(connect).not.toHaveBeenCalled()
    const team = f.controller.team(f.project.id)
    expect(team.plugins).toMatchObject([{ id: previous.id, name: 'Local label', url: newAddress }])
    expect(team.members).toEqual(followTeam.members)
    expect(team.tools!.permissions).not.toHaveProperty(toolId)
    expect(f.controller.team(other.id)).toEqual(custom)
    expect(await f.library.environment(previous.id)).toEqual({})
    for (const scope of scopes)
      expect(await grants.read(scope)).toMatchObject({ mode: 'manual', tools: {} })
    expect((await f.library.settingsStore.global()).plugins[0]!.plugin).toMatchObject({
      id: previous.id,
      url: newAddress,
    })
  })

  it('refreshes only the reviewed HTTP catalogue and stores the server-reported version', async () => {
    const f = await fixture()
    const plugin = mcp()
    const provider = pluginProviderId(plugin.id)
    const discovery = vi
      .spyOn(ToolServices.prototype, 'checkPlugin')
      .mockResolvedValueOnce({ tools: [fixtureTool({ id: `${provider}/old` })], version: '1.0.0' })
      .mockResolvedValueOnce({ tools: [fixtureTool({ id: `${provider}/new` })], version: '2.0.0' })
    await f.controller.command({ type: 'add-mcp-plugins', plugins: [{ plugin, credentials: {} }] })
    await f.controller.checkPlugin({ plugin })
    const id = randomUUID()
    await expect(
      f.controller.previewPluginUpdates({ id, pluginId: plugin.id }),
    ).resolves.toMatchObject([{ status: 'ready', currentVersion: '1.0.0', nextVersion: '2.0.0' }])
    expect(f.controller.snapshot().toolCatalog?.map(({ id }) => id)).toContain(`${provider}/old`)
    expect(f.controller.snapshot().settings!.global.plugins[0]!.version).toBe('1.0.0')
    await expect(f.controller.applyPluginUpdates(id)).resolves.toMatchObject([
      { status: 'updated' },
    ])
    expect(discovery).toHaveBeenCalledTimes(2)
    const catalogue = f.controller.snapshot().toolCatalog?.map(({ id }) => id)
    expect(catalogue).not.toContain(`${provider}/old`)
    expect(catalogue).toContain(`${provider}/new`)
    expect((await f.library.settingsStore.global()).plugins[0]!.version).toBe('2.0.0')
  })

  it('cancels a passive update check without leaving an applicable review', async () => {
    const f = await fixture()
    const plugin = mcp()
    const started = deferred()
    const discovery = vi.spyOn(ToolServices.prototype, 'checkPlugin').mockImplementation(
      async (_plugin, _directory, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          started.resolve()
        }),
    )
    await f.controller.command({ type: 'add-mcp-plugins', plugins: [{ plugin, credentials: {} }] })
    const id = randomUUID()
    const check = f.controller.previewPluginUpdates({ id, pluginId: plugin.id })
    const canceled = expect(check).rejects.toMatchObject({ name: 'AbortError' })
    await started.promise
    expect(f.controller.hasActiveWork()).toBe(false)
    f.controller.cancelPluginUpdate(id)
    await canceled
    expect(discovery).toHaveBeenCalledOnce()
    await expect(f.controller.applyPluginUpdates(id)).rejects.toThrow('no longer available')
    expect(f.controller.snapshot().settings!.global.plugins[0]!.version).toBeUndefined()
  })
})
