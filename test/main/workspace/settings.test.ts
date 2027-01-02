import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'
import type { AgentTemplate } from '../../../src/shared/agent-library'
import { mcpPluginSchema } from '../../../src/shared/plugin-library'
import { StoragePaths } from '../../../src/main/storage/paths'
import { inspectWorkspace, repositoryId } from '../../../src/main/projects/source-workspaces'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
})

async function controller(directory?: string) {
  const data = directory ?? (await temporaryDirectory())
  const instance = new WorkspaceController(data)
  controllers.push(instance)
  await instance.initialize()
  return { instance, directory: data }
}

describe('Settings through WorkspaceController', () => {
  it('retains starter origin on rename but not on a user copy', async () => {
    const { instance } = await controller()
    const starter = instance.snapshot().settings!.global.agentTemplates[0]!
    const renamed = await instance.command({
      type: 'save-agent-template',
      template: { ...starter, name: 'Custom name' },
    })
    expect(renamed.settings!.global.agentTemplates[0]!.builtinId).toBe(starter.builtinId)
    const copied = await instance.command({
      type: 'save-agent-template',
      template: { ...starter, id: crypto.randomUUID(), revision: 0 },
    })
    expect(copied.settings!.global.agentTemplates.at(-1)).not.toHaveProperty('builtinId')
  })

  it('persists Agent templates without a project and rejects stale saves and deletes', async () => {
    const { instance, directory } = await controller()
    const starters = instance.snapshot().settings!.global.agentTemplates
    const reference = { id: 'issues', name: 'Issues', type: 'mcp' as const }
    const plugin = mcpPluginSchema.parse({
      ...reference,
      enabled: true,
      transport: 'http',
      url: 'https://issues.example.invalid/mcp',
    })
    await instance.command({ type: 'add-mcp-plugins', plugins: [{ plugin, credentials: {} }] })
    const template: AgentTemplate = {
      id: crypto.randomUUID(),
      revision: 0,
      name: 'Reviewer',
      description: '',
      prompt: 'Review changes.',
      plugins: [reference],
    }
    const created = await instance.command({ type: 'save-agent-template', template })
    expect(created.settings!.global.agentTemplates).toEqual([
      ...starters,
      { ...template, revision: 1 },
    ])
    await instance.command({ type: 'remove-library-plugin', id: reference.id })
    await instance.shutdown()
    const restored = (await controller(directory)).instance
    const first = restored.snapshot().settings!.global.agentTemplates.at(-1)!
    expect(first).toEqual({ ...template, plugins: [], revision: 2 })
    const save = (template: AgentTemplate) =>
      restored.command({ type: 'save-agent-template', template })
    const remove = (revision: number) =>
      restored.command({ type: 'delete-agent-template', id: template.id, revision })
    const edited = { ...first, description: 'Code review' }
    await save(edited)
    await expect(save(first)).rejects.toThrow(/template changed/)
    await expect(remove(1)).rejects.toThrow(/template changed/)
    expect(restored.snapshot().settings!.global.agentTemplates).toEqual([
      ...starters,
      { ...edited, revision: 3 },
    ])
    await remove(3)
    await expect(save(edited)).rejects.toThrow(/template changed/)
    expect(
      (await restored.command({ type: 'reload-settings' })).settings!.global.agentTemplates,
    ).toEqual(starters)
  })

  it('persists application settings and project Teams independently across restarts', async () => {
    const { instance, directory } = await controller()
    const first = (await instance.openProject(await makeRepository())).projects[0]!
    const defaultPrompt = first.team.members[0]!.prompt
    const team = structuredClone(first.team)
    team.members[0]!.prompt = 'Keep these project instructions.'
    await instance.command({ type: 'save-team', projectId: first.id, team })
    await instance.command({
      type: 'save-terminal-font',
      terminalFontFamily: 'Hack Nerd Font Mono',
    })
    await instance.command({ type: 'save-appearance', appearance: 'dark' })
    await instance.command({ type: 'save-transparency', reduceTransparency: true })
    await instance.command({ type: 'save-update-check', checkForUpdatesOnStartup: false })
    const secondRoot = await makeRepository()
    const second = await instance.openProject(secondRoot)
    expect(second.settings?.global.appearance).toBe('dark')
    expect(second.settings?.global.reduceTransparency).toBe(true)
    expect(second.settings?.global.terminalFontFamily).toBe('Hack Nerd Font Mono')
    expect(
      second.projects.find((project) => project.path === secondRoot)?.team.members[0]?.prompt,
    ).toBe(defaultPrompt)
    const index = JSON.parse(await readFile(join(directory, 'workspace.json'), 'utf8'))
    expect(index.version).toBe(2)
    expect(index.repositoryIds).toEqual([first.id, second.activeProjectId])
    expect(index).not.toHaveProperty('projects')
    const metadata = JSON.parse(
      await readFile(new StoragePaths(directory).repositoryMetadata(first.id), 'utf8'),
    )
    expect(metadata.project).not.toHaveProperty('team')
    await instance.shutdown()
    const restored = (await controller(directory)).instance.snapshot()
    expect(restored.storageError).toBeNull()
    expect(restored.settings?.global.appearance).toBe('dark')
    expect(restored.settings?.global.reduceTransparency).toBe(true)
    expect(restored.settings?.global.checkForUpdatesOnStartup).toBe(false)
    expect(restored.settings?.global.terminalFontFamily).toBe('Hack Nerd Font Mono')
    expect(restored.projects.find((project) => project.id === first.id)?.team).toEqual(team)
    expect(restored.projects.every((project) => !project.settingsError)).toBe(true)
  })

  it('reloads transparency without resetting the theme and rejects malformed global settings', async () => {
    const { instance } = await controller()
    expect(instance.snapshot().settings!.global.reduceTransparency).toBe(false)
    await instance.command({ type: 'save-transparency', reduceTransparency: true })
    await instance.command({ type: 'save-appearance', appearance: 'dark' })
    const saved = instance.snapshot().settings!
    expect(saved.global.reduceTransparency).toBe(true)
    await writeFile(saved.globalPath, stringify({ ...saved.global, reduceTransparency: false }))
    const reloaded = await instance.command({ type: 'reload-settings' })
    expect(reloaded.settings!.global).toMatchObject({
      appearance: 'dark',
      reduceTransparency: false,
    })
    const invalid = 'version: 1\nreduceTransparency: "true"\n'
    await writeFile(saved.globalPath, invalid)
    await expect(instance.command({ type: 'reload-settings' })).rejects.toThrow(
      'reduceTransparency:',
    )
    await expect(
      instance.command({ type: 'save-transparency', reduceTransparency: true }),
    ).rejects.toThrow('reduceTransparency:')
    expect(instance.snapshot().settings!.global.reduceTransparency).toBe(false)
    expect(await readFile(saved.globalPath, 'utf8')).toBe(invalid)
  })

  it('shares one user-side Team and session list when a worktree is opened first and after restart', async () => {
    const { instance, directory } = await controller()
    const root = await makeRepository()
    const worktree = join(await temporaryDirectory(), 'worktree')
    await testGit(root, 'worktree', 'add', '-b', 'settings-worktree', worktree)
    const opened = (await instance.openProject(worktree)).projects[0]!
    expect(opened.path).toBe(root)
    expect(opened.workspace?.path).toBe(worktree)
    expect(opened.id).toBe(repositoryId(await inspectWorkspace(root)))
    const team = structuredClone(opened.team)
    team.members[0]!.prompt = 'Persistent repository instructions'
    await instance.command({ type: 'save-team', projectId: opened.id, team })
    const first = await instance.command({
      type: 'create-discussion',
      projectId: opened.id,
      title: 'First',
    })
    const switched = await instance.openProject(root)
    expect(switched.projects).toHaveLength(1)
    expect(switched.projects[0]!.team).toEqual(team)
    expect(switched.projects[0]!.settingsPath).toBe(new StoragePaths(directory).team(opened.id))
    expect(switched.discussions).toEqual(first.discussions)
    await instance.command({ type: 'create-discussion', projectId: opened.id, title: 'Second' })
    await instance.shutdown()
    const restored = (await controller(directory)).instance
    const reopened = await restored.openProject(worktree)
    expect(reopened.projects).toHaveLength(1)
    expect(reopened.projects[0]!.id).toBe(opened.id)
    expect(reopened.projects[0]!.team).toEqual(team)
    expect(reopened.discussions.map((item) => item.title)).toEqual(['First', 'Second'])
    expect(await testGit(root, 'status', '--porcelain')).toBe('')
    expect(await testGit(worktree, 'status', '--porcelain')).toBe('')
    await expect(stat(join(root, '.cohort'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(worktree, '.cohort'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('detects stale saves and reloads user-owned Team edits without a project trust workflow', async () => {
    const { instance, directory } = await controller()
    const root = await makeRepository()
    const project = (await instance.openProject(root)).projects[0]!
    await instance.command({ type: 'create-discussion', projectId: project.id })
    const editedTeam = structuredClone(project.team)
    editedTeam.members[0]!.prompt = 'Manually edited instructions'
    const content = stringify({
      version: 1,
      team: editedTeam,
    })
    const path = new StoragePaths(directory).team(project.id)
    await writeFile(path, content)
    await expect(
      instance.command({ type: 'save-team', projectId: project.id, team: project.team }),
    ).rejects.toThrow('changed on disk')
    expect(await readFile(path, 'utf8')).toBe(content)
    const reloaded = await instance.command({
      type: 'reload-settings',
      projectId: project.id,
    })
    expect(reloaded.projects[0]!.team.members[0]!.prompt).toBe('Manually edited instructions')
    expect(reloaded.projects[0]!.settingsError).toBeNull()
    expect(reloaded.projects[0]).not.toHaveProperty('settingsNeedsTrust')
  })

  it('surfaces malformed settings without replacing files or losing the saved configuration', async () => {
    const { instance, directory } = await controller()
    const root = await makeRepository()
    const project = (await instance.openProject(root)).projects[0]!
    const file = new StoragePaths(directory).team(project.id)
    await writeFile(file, 'version: 1\nteam: [broken')
    await expect(
      instance.command({ type: 'reload-settings', projectId: project.id }),
    ).rejects.toThrow('Invalid YAML')
    await expect(
      instance.command({ type: 'save-team', projectId: project.id, team: project.team }),
    ).rejects.toThrow('Agents and Team saves are blocked')
    expect(await readFile(file, 'utf8')).toBe('version: 1\nteam: [broken')
    const globalFile = instance.snapshot().settings!.globalPath
    await writeFile(globalFile, 'version: 1\nappearance: auto\n')
    await expect(instance.command({ type: 'reload-settings' })).rejects.toThrow('appearance:')
    expect(instance.snapshot().settings!.globalError).toContain('appearance:')
    expect(await readFile(globalFile, 'utf8')).toBe('version: 1\nappearance: auto\n')
  })

  it('does not read, overwrite or migrate project-owned configuration', async () => {
    const { instance } = await controller()
    const root = await makeRepository()
    const projectSettings = join(root, '.cohort', 'settings.yaml')
    await mkdir(join(root, '.cohort'))
    const content = 'version: 1\nteam: [invalid settings data\n'
    await writeFile(projectSettings, content)
    const project = (await instance.openProject(root)).projects[0]!
    expect(project.settingsError).toBeNull()
    expect(project.team.members[0]!.name).toBe('Coordinator')
    const updated = structuredClone(project.team)
    updated.members[0]!.prompt = 'User-owned instructions'
    await instance.command({
      type: 'save-team',
      projectId: project.id,
      team: updated,
    })
    expect(await readFile(projectSettings, 'utf8')).toBe(content)
  })

  it('does not merge separate clones with the same remote and deduplicates concurrent worktree opens', async () => {
    const { instance } = await controller()
    const root = await makeRepository()
    const clone = await makeRepository()
    for (const path of [root, clone])
      await testGit(path, 'remote', 'add', 'origin', 'https://example.invalid/shared.git')
    const worktree = join(await temporaryDirectory(), 'linked')
    await testGit(root, 'worktree', 'add', '-b', 'linked', worktree)
    await Promise.all([instance.openProject(root), instance.openProject(worktree)])
    const first = instance.snapshot().projects[0]!
    const defaultPrompt = first.team.members[0]!.prompt
    const firstTeam = structuredClone(first.team)
    firstTeam.members[0]!.prompt = 'Only this clone'
    await instance.command({
      type: 'save-team',
      projectId: first.id,
      team: firstTeam,
    })
    const opened = await instance.openProject(clone)
    expect(opened.projects).toHaveLength(2)
    expect(opened.projects.find((item) => item.id === first.id)!.team.members[0]!.prompt).toBe(
      'Only this clone',
    )
    expect(opened.projects.find((item) => item.id !== first.id)!.team.members[0]!.prompt).toBe(
      defaultPrompt,
    )
  })

  it('recovers the repository Team and sessions by key when the recent-repository index is missing', async () => {
    const { instance, directory } = await controller()
    const root = await makeRepository()
    const project = (await instance.openProject(root)).projects[0]!
    const savedTeam = structuredClone(project.team)
    savedTeam.members[0]!.prompt = 'Persistent repository instructions'
    await instance.command({
      type: 'save-team',
      projectId: project.id,
      team: savedTeam,
    })
    const created = await instance.command({
      type: 'create-discussion',
      projectId: project.id,
      title: 'Recovered by repository key',
    })
    await instance.shutdown()
    await rm(join(directory, 'workspace.json'))
    const restored = (await controller(directory)).instance
    expect(restored.snapshot().projects).toHaveLength(0)
    const recovered = await restored.openProject(root)
    expect(recovered.projects[0]!.id).toBe(project.id)
    expect(recovered.projects[0]!.team.members[0]!.prompt).toBe(
      'Persistent repository instructions',
    )
    expect(recovered.discussions).toEqual(created.discussions)
  })

  it('does not replace corrupt repository data when reopening an unlisted repository', async () => {
    const { instance, directory } = await controller()
    const root = await makeRepository()
    const project = (await instance.openProject(root)).projects[0]!
    await instance.shutdown()
    await rm(join(directory, 'workspace.json'))
    const metadataPath = new StoragePaths(directory).repositoryMetadata(project.id)
    const original = '{invalid repository metadata'
    await writeFile(metadataPath, original)
    const restored = (await controller(directory)).instance
    await expect(restored.openProject(root)).rejects.toThrow(metadataPath)
    expect(restored.snapshot().projects).toHaveLength(0)
    expect(await readFile(metadataPath, 'utf8')).toBe(original)
  })
})
