import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { defaultTeam } from '../../../src/shared/team'
import { SETTINGS_FILENAME } from '../../../src/shared/brand'
import { SettingsStore, settingsHash } from '../../../src/main/storage/settings-store'
import { StoragePaths, toolProjectId, toolSessionId } from '../../../src/main/storage/paths'
import { inspectProject } from '../../../src/main/projects/project-files'

describe('YAML Settings persistence', () => {
  it('creates global and repository Team files only in application data', async () => {
    const directory = await temporaryDirectory()
    const root = join(directory, 'project')
    const data = join(directory, 'application')
    await mkdir(root)
    const store = new SettingsStore(data)
    expect(await store.initializeGlobal()).toEqual({
      version: 1,
      appearance: 'system',
      reduceTransparency: false,
      surfaceTransparency: 25,
      checkForUpdatesOnStartup: true,
      terminalFontFamily: null,
      providers: [],
      plugins: [],
    })
    expect(await store.repository('repository')).toEqual({ version: 1, team: defaultTeam() })
    expect(store.globalPath).toBe(join(data, SETTINGS_FILENAME))
    const teamPath = join(data, 'repositories', 'repository', 'team.yaml')
    expect(store.paths.team('repository')).toBe(teamPath)
    expect(parse(await readFile(store.globalPath, 'utf8')).appearance).toBe('system')
    expect(parse(await readFile(teamPath, 'utf8')).team).toEqual(defaultTeam())
    expect(await readdir(root)).toEqual([])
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
    })
    await writeFile(store.globalPath, ' ', { flag: 'a' })
    await expect(store.global()).rejects.toThrow('exceeds 16 MiB')
    expect((await stat(store.globalPath)).size).toBe(limit + 1)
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
