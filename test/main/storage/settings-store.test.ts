import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { defaultTeam } from '../../../src/shared/team'
import { personalTeam } from '../../../src/shared/personal'
import { storedTeamSchema } from '../../../src/main/storage/team-migration'
import { SETTINGS_FILENAME } from '../../../src/shared/brand'
import { SettingsStore, settingsHash } from '../../../src/main/storage/settings-store'
import { starterAgentTemplates } from '../../../src/main/starter-agent-templates'
import { StoragePaths, toolProjectId, toolSessionId } from '../../../src/main/storage/paths'
import { inspectProject } from '../../../src/main/projects/project-files'

describe('YAML Settings persistence', () => {
  it('creates global and repository Team files only in application data', async () => {
    const directory = await temporaryDirectory()
    const root = join(directory, 'project')
    const data = join(directory, 'application')
    await mkdir(root)
    const store = new SettingsStore(data)
    const settings = await store.initializeGlobal()
    expect(settings).toEqual({
      version: 1,
      appearance: 'system',
      reduceTransparency: false,
      surfaceTransparency: 25,
      checkForUpdatesOnStartup: true,
      terminalFontFamily: null,
      providers: [],
      plugins: [],
      agentLibraryInitialized: true,
      agentTemplates: expect.any(Array),
    })
    const builtin = join('resources', 'agents', 'builtin')
    const files = (await readdir(builtin)).filter((file) => file.endsWith('.yaml')).sort()
    expect(files.length).toBeGreaterThan(0)
    expect(settings.agentTemplates).toHaveLength(files.length)
    for (const [index, file] of files.entries()) {
      const {
        name,
        instructions,
        description = '',
        plugins = [],
      } = parse(await readFile(join(builtin, file), 'utf8'))
      expect(settings.agentTemplates[index]).toMatchObject({
        builtinId: file.slice(0, -'.yaml'.length),
        name,
        prompt: instructions.trim(),
        description,
        plugins,
      })
    }
    expect(await new SettingsStore(data).initializeGlobal()).toEqual(settings)
    expect(await store.repository('repository')).toEqual({ version: 1, team: defaultTeam() })
    expect(store.globalPath).toBe(join(data, SETTINGS_FILENAME))
    const teamPath = join(data, 'repositories', 'repository', 'team.yaml')
    expect(store.paths.team('repository')).toBe(teamPath)
    expect(parse(await readFile(store.globalPath, 'utf8')).appearance).toBe('system')
    expect(parse(await readFile(teamPath, 'utf8')).team).toEqual(defaultTeam())
    expect(await readdir(root)).toEqual([])
  })

  it('loads standalone and plugin-backed YAML templates in filename order', async () => {
    const directory = await temporaryDirectory()
    const plugins = [
      { type: 'skill', id: 'checks', name: 'Release checks' },
      { type: 'mcp', id: 'issues', name: 'Issue tracker' },
    ]
    await writeFile(
      join(directory, 'release-checks.yaml'),
      stringify({ name: 'Checks', instructions: 'Inspect.\nReport.', plugins }),
    )
    await writeFile(join(directory, 'notes.yaml'), 'name: Notes\ninstructions: Summarize.')
    expect(await starterAgentTemplates(directory)).toMatchObject([
      { name: 'Notes', prompt: 'Summarize.', description: '', plugins: [] },
      { name: 'Checks', prompt: 'Inspect.\nReport.', plugins },
    ])
  })

  it('rejects untyped references and IDs shared by a Skill and an MCP server', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'reviewer.yaml')
    const reference = { id: 'checks', name: 'Checks' }
    for (const plugins of [
      [reference],
      [
        { ...reference, type: 'skill' },
        { ...reference, type: 'mcp' },
      ],
    ]) {
      await writeFile(file, stringify({ name: 'Reviewer', instructions: 'Review.', plugins }))
      await expect(starterAgentTemplates(directory)).rejects.toThrow(/reviewer\.yaml[\s\S]*plugins/)
    }
  })

  it('identifies the offending YAML file for invalid or executable plugin definitions', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'invalid.yaml')
    await writeFile(file, 'name: Wrong\ninstructions: ""')
    await expect(starterAgentTemplates(directory)).rejects.toThrow(
      /invalid\.yaml[\s\S]*instructions/,
    )
    await writeFile(
      file,
      stringify({
        name: 'Wrong',
        instructions: 'Check.',
        plugins: [{ type: 'mcp', id: 'issues', name: 'Issues', command: 'example' }],
      }),
    )
    await expect(starterAgentTemplates(directory)).rejects.toThrow(/invalid\.yaml[\s\S]*command/)
  })

  it('preserves edited templates and does not restore deleted starters', async () => {
    const directory = await temporaryDirectory()
    const store = new SettingsStore(directory)
    const { agentTemplates } = await store.initializeGlobal()
    const edited = { ...agentTemplates[0]!, prompt: 'My custom instructions.', revision: 2 }
    for (const library of [[edited], []]) {
      await store.updateGlobal((settings) => ({ ...settings, agentTemplates: library }))
      expect((await new SettingsStore(directory).initializeGlobal()).agentTemplates).toEqual(
        library,
      )
    }
  })

  it.each(['', 'agentTemplates: []'])(
    'fills an existing empty library only once: %s',
    async (field) => {
      const directory = await temporaryDirectory()
      const store = new SettingsStore(directory)
      await writeFile(store.globalPath, `version: 1\nappearance: dark\n${field}\n`)
      const first = await store.initializeGlobal()
      expect(first.appearance).toBe('dark')
      expect(first.agentTemplates).toHaveLength(6)
      expect(await new SettingsStore(directory).initializeGlobal()).toEqual(first)
      await store.updateGlobal((settings) => ({ ...settings, agentTemplates: [] }))
      expect((await new SettingsStore(directory).initializeGlobal()).agentTemplates).toEqual([])
    },
  )

  it('does not seed an existing nonempty library even after the user later clears it', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    const custom = {
      id: crypto.randomUUID(),
      revision: 4,
      name: 'Tester',
      prompt: 'My instructions.',
      description: '',
      plugins: [],
    }
    await writeFile(store.globalPath, stringify({ version: 1, agentTemplates: [custom] }))
    expect((await store.initializeGlobal()).agentTemplates).toEqual([custom])
    await store.updateGlobal((settings) => ({ ...settings, agentTemplates: [] }))
    expect((await store.initializeGlobal()).agentTemplates).toEqual([])
  })

  it('serializes global updates without losing Providers or appearance preferences', async () => {
    const directory = await temporaryDirectory()
    const first = new SettingsStore(directory)
    const second = new SettingsStore(directory)
    const provider = {
      id: 'provider',
      name: 'Provider',
      provider: { type: 'copilot-token' as const },
    }
    await Promise.all([
      first.updateGlobal((settings) => ({ ...settings, appearance: 'dark' })),
      second.updateGlobal((settings) => ({ ...settings, providers: [provider] })),
      first.updateGlobal((settings) => ({ ...settings, reduceTransparency: true })),
      second.updateGlobal((settings) => ({ ...settings, terminalFontFamily: 'JetBrains Mono' })),
    ])
    expect(await first.global()).toEqual({
      version: 1,
      appearance: 'dark',
      reduceTransparency: true,
      surfaceTransparency: 25,
      checkForUpdatesOnStartup: true,
      terminalFontFamily: 'JetBrains Mono',
      providers: [provider],
      plugins: [],
      agentTemplates: [],
    })
    expect(await readdir(directory)).toEqual([SETTINGS_FILENAME])
  })

  it('keeps malformed YAML intact and identifies invalid fields', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    for (const content of [
      'version: [',
      'version: 1\nappearance: auto\n',
      'version: 1\nreduceTransparency: "true"\n',
      'version: 1\nappearance: dark\nappearance: light\n',
    ]) {
      await writeFile(store.globalPath, content)
      await expect(store.global()).rejects.toThrow(/Invalid (YAML|settings)/)
      await expect(
        store.updateGlobal((settings) => ({ ...settings, appearance: 'light' })),
      ).rejects.toThrow()
      expect(await readFile(store.globalPath, 'utf8')).toBe(content)
    }
    await writeFile(store.globalPath, 'version: 1\nappearance: auto\n')
    await expect(store.global()).rejects.toThrow('appearance:')
  })

  it('accepts the 16 MiB read boundary and rejects larger settings files without changing them', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    const limit = 16 * 1024 * 1024
    await writeFile(
      store.globalPath,
      stringify({ version: 1, appearance: 'system', providers: [] }).padEnd(limit, ' '),
    )
    expect(await store.global()).toEqual({
      version: 1,
      appearance: 'system',
      reduceTransparency: false,
      surfaceTransparency: 25,
      checkForUpdatesOnStartup: true,
      terminalFontFamily: null,
      providers: [],
      plugins: [],
      agentTemplates: [],
    })
    await writeFile(store.globalPath, ' ', { flag: 'a' })
    await expect(store.global()).rejects.toThrow('exceeds 16 MiB')
    expect((await stat(store.globalPath)).size).toBe(limit + 1)
  })

  it('migrates the actual legacy coordinator on read and writes only the new Team shape on save', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    const { team } = await store.repository('repository')
    const path = store.paths.team('repository')
    const member = team.members[0]!
    const lead = { ...member, id: 'lead', name: 'Lead' }
    const legacy = {
      version: 1,
      defaults: team.defaults,
      plugins: [],
      members: [
        { ...member, role: 'implementer' },
        { ...lead, role: 'coordinator' },
      ],
    }
    const content = stringify({ version: 1, team: legacy })
    await writeFile(path, content)
    const loaded = await store.repository('repository')
    expect(loaded.team).toEqual({ ...team, coordinatorId: 'lead', members: [member, lead] })
    expect(await readFile(path, 'utf8')).toBe(content)
    await store.saveRepository('repository', loaded, settingsHash(loaded))
    expect(parse(await readFile(path, 'utf8'))).toEqual(loaded)
  })

  it('keeps disabled and denied creation tools restricted under the library tool name', () => {
    const team = personalTeam()
    team.tools = { builtins: [], permissions: { 'app/create_agent': 'deny' } }
    team.members[0]!.tools = { disabled: ['app/create_agent'] }
    expect(storedTeamSchema.parse(team)).toEqual(team)
    const saved = storedTeamSchema.parse({
      ...team,
      members: [{ ...team.members[0], role: 'coordinator' }],
    })
    expect(saved.tools?.permissions).toEqual({
      'app/create_agent': 'deny',
      'app/add_agent_from_library': 'deny',
    })
    expect(saved.members[0]!.tools?.disabled).toEqual([
      'app/create_agent',
      'app/add_agent_from_library',
    ])
  })

  it('migrates a single Instant assistant without making standalone Team imports permissive', () => {
    const team = personalTeam()
    const { coordinatorId, ...legacy } = team
    const agent = { ...legacy, members: [{ ...team.members[0]!, role: 'coordinator' }] }
    expect(storedTeamSchema.parse(agent)).toEqual(team)
    expect(storedTeamSchema.parse({ ...agent, coordinatorId })).toEqual(team)
    expect(storedTeamSchema.safeParse({ ...agent, unexpected: true }).success).toBe(false)
    expect(storedTeamSchema.safeParse(legacy).success).toBe(false)
  })

  it('rejects missing, conflicting, partial, and invalid legacy coordinator assignments', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    const { team } = await store.repository('repository')
    const path = store.paths.team('repository')
    const first = { ...team.members[0]!, role: 'coordinator' }
    const second = { ...team.members[0]!, id: 'other' }
    for (const members of [
      [{ ...first, role: 'specialist' }],
      [first, { ...second, role: 'coordinator' }],
      [
        { ...first, role: 'reviewer' },
        { ...second, role: 'coordinator' },
      ],
      [first, second],
      [first, { ...second, role: 'invalid' }],
    ]) {
      const content = stringify({ version: 1, team: { ...team, members } })
      await writeFile(path, content)
      await expect(store.repository('repository')).rejects.toThrow('Invalid settings')
      expect(await readFile(path, 'utf8')).toBe(content)
    }
  })

  it('migrates valid legacy Agent templates without losing revisions or accepting invalid roles', async () => {
    const store = new SettingsStore(await temporaryDirectory())
    const template = {
      id: 'f72d8e33-acb9-4f38-983d-6b2c96f79160',
      revision: 4,
      name: 'Editor',
      description: 'Review edits',
      prompt: 'Review the change.',
      plugins: [],
    }
    const legacy = (role: string) =>
      stringify({ version: 1, agentTemplates: [{ ...template, role }] })
    await writeFile(store.globalPath, legacy('reviewer'))
    expect((await store.initializeGlobal()).agentTemplates).toEqual([template])
    await store.updateGlobal((settings) => ({ ...settings, appearance: 'light' }))
    expect(parse(await readFile(store.globalPath, 'utf8')).agentTemplates).toEqual([template])
    for (const role of ['coordinator', 'invalid']) {
      await writeFile(store.globalPath, legacy(role))
      await expect(store.global()).rejects.toThrow('agentTemplates.0.role')
    }
  })

  it('rejects stale repository saves and does not overwrite manual edits', async () => {
    const root = await temporaryDirectory()
    const store = new SettingsStore(join(root, 'data'))
    const original = await store.repository('repository')
    const modified = {
      ...original,
      team: {
        ...original.team,
        members: [{ ...original.team.members[0]!, prompt: 'Edited manually' }],
      },
    }
    const content = stringify(modified)
    const path = store.paths.team('repository')
    await writeFile(path, content)
    await expect(
      store.saveRepository('repository', original, settingsHash(original)),
    ).rejects.toThrow('changed on disk')
    expect(await readFile(path, 'utf8')).toBe(content)
    const updated = await store.repository('repository')
    const saved = {
      ...updated,
      team: {
        ...updated.team,
        members: [{ ...updated.team.members[0]!, prompt: 'Saved through UI' }],
      },
    }
    expect(await store.saveRepository('repository', saved, settingsHash(updated))).toBe(
      settingsHash(saved),
    )
    expect((await store.repository('repository')).team.members[0]!.prompt).toBe('Saved through UI')
    expect(await readdir(store.paths.repository('repository'))).toEqual(['team.yaml'])
  })

  it('keeps session files and repository grants in their explicit scopes and rejects unsafe keys', async () => {
    const root = await temporaryDirectory()
    const paths = new StoragePaths(root)
    const session = toolSessionId('repository', 'discussion')
    expect(paths.history('repository', 'discussion')).toBe(
      join(root, 'repositories', 'repository', 'sessions', 'discussion', 'history.json'),
    )
    expect(paths.attachments(session)).toBe(
      join(root, 'repositories', 'repository', 'sessions', 'discussion', 'attachments'),
    )
    expect(paths.toolGrants(toolProjectId('repository'))).toBe(
      join(root, 'repositories', 'repository', 'tool-grants.json'),
    )
    expect(paths.toolGrants(session)).toBe(
      join(root, 'repositories', 'repository', 'sessions', 'discussion', 'tool-grants.json'),
    )
    for (const unsafe of ['..', '../outside', 'C:\\outside', 'with/slash', 'with\\slash'])
      expect(() => paths.repository(unsafe)).toThrow()
    expect(() => paths.session('not-a-scope')).toThrow()
    expect(() => paths.session(JSON.stringify({ projectId: '../outside' }))).toThrow()
  })

  it.each([false, true])(
    'does not include settings in source fingerprints (Git repository: %s)',
    async (repository) => {
      const root = repository
        ? await makeRepository()
        : await mkdtemp(join(tmpdir(), 'cohort-settings-source-'))
      try {
        if (!repository) await writeFile(join(root, 'feature.ts'), 'export const value = 1')
        const before = await inspectProject(root)
        expect(before.files.map((file) => file.path)).toContain('feature.ts')
        await new SettingsStore(await temporaryDirectory()).repository('repository')
        const after = await inspectProject(root)
        expect(after.codeState.id).toBe(before.codeState.id)
        expect(after.files).toEqual(before.files)
      } finally {
        if (!repository) await rm(root, { recursive: true, force: true })
      }
    },
  )

  it('skips unrecognized fields in saved settings.yaml and team.yaml while rejecting invalid values', async () => {
    const directory = await temporaryDirectory()
    const store = new SettingsStore(directory)
    await store.initializeGlobal()
    await store.repository('repository')

    await writeFile(
      store.globalPath,
      stringify({
        version: 1,
        appearance: 'dark',
        obsoleteSetting: 'ignore-me',
        providers: [],
        plugins: [],
      }),
    )
    const global = await store.global()
    expect(global.appearance).toBe('dark')
    expect(global).not.toHaveProperty('obsoleteSetting')

    const teamPath = store.paths.team('repository')
    const repo = parse(await readFile(teamPath, 'utf8'))
    repo.team.name = 'Legacy Team Name'
    repo.team.members[0].legacyField = true
    await writeFile(teamPath, stringify(repo))

    const loadedRepo = await store.repository('repository')
    expect(loadedRepo.team).not.toHaveProperty('name')
    expect(loadedRepo.team.members[0]).not.toHaveProperty('legacyField')
  })
})
