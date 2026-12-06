import { randomUUID } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import type { McpPlugin, PluginLibraryEntry } from '../../../src/shared/plugin-library'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { testCredentialCipher as cipher } from '../../support/credential-cipher'

function entry(name = 'Service'): PluginLibraryEntry & { plugin: McpPlugin } {
  return {
    plugin: {
      id: randomUUID(),
      name,
      enabled: true,
      type: 'mcp',
      transport: 'http',
      url: 'https://example.invalid/mcp',
      command: '',
      args: [],
      environment: [],
      headerEnvironment: { Authorization: 'AUTH' },
    },
    source: { type: 'manual', location: 'https://example.invalid/mcp' },
    addedAt: 1,
  }
}

describe('Global Plugin library and credentials', () => {
  it('stores only safe metadata in YAML and encrypted per-Plugin credentials without changing process.env', async () => {
    const root = await temporaryDirectory()
    const store = new SettingsStore(root)
    const secure = cipher()
    const library = new PluginLibrary(root, store, secure)
    const first = entry('First')
    const second = entry('Second')
    const environment = { ...process.env }
    await library.add([first, second], {
      [first.plugin.id]: { AUTH: 'synthetic-first-secret' },
      [second.plugin.id]: { AUTH: 'synthetic-second-secret' },
    })
    const yaml = await readFile(store.globalPath, 'utf8')
    const registry = await readFile(join(root, 'plugins', 'credentials.json'), 'utf8')
    expect(yaml).not.toContain('synthetic-')
    expect(registry).not.toContain('synthetic-')
    expect(await library.credentialNames()).toEqual({
      [first.plugin.id]: ['AUTH'],
      [second.plugin.id]: ['AUTH'],
    })
    expect(
      await new PluginLibrary(root, store, secure).environment(first.plugin.id, first.plugin),
    ).toEqual({ AUTH: 'synthetic-first-secret' })
    expect(await library.environment(second.plugin.id, second.plugin)).toEqual({
      AUTH: 'synthetic-second-secret',
    })
    expect(process.env).toEqual(environment)
    await expect(
      library.environment(first.plugin.id, { ...first.plugin, url: 'https://other.invalid/mcp' }),
    ).rejects.toThrow('credential binding')
    await store.updateGlobal((settings) => ({
      ...settings,
      plugins: settings.plugins.map((entry) =>
        entry.plugin.id === first.plugin.id
          ? { ...entry, plugin: { ...first.plugin, url: 'https://other.invalid/mcp' } }
          : entry,
      ),
    }))
    await expect(library.environment(first.plugin.id)).rejects.toThrow('credential binding')
    await expect(
      library.saveCredentials(first.plugin.id, { AUTH: 'synthetic-new-secret' }, [], first.plugin),
    ).rejects.toThrow('configuration changed')
    await store.updateGlobal((settings) => ({ ...settings, plugins: [first, second] }))
    await expect(
      library.saveCredentials(first.plugin.id, { AUTH: 'synthetic-new-secret' }, ['AUTH']),
    ).rejects.toThrow('not both')
    await library.saveCredentials(first.plugin.id, { AUTH: 'synthetic-replacement' }, [])
    expect(await library.environment(first.plugin.id)).toEqual({ AUTH: 'synthetic-replacement' })
    await library.saveCredentials(first.plugin.id, {}, ['AUTH'])
    expect(await library.environment(first.plugin.id)).toEqual({})
    await library.remove(first.plugin.id)
    expect((await store.global()).plugins).toEqual([second])
    expect(await library.credentialNames()).toEqual({ [second.plugin.id]: ['AUTH'] })
  })

  it('preserves appearance, transparency and Providers during concurrent Plugin writes', async () => {
    const root = await temporaryDirectory()
    const store = new SettingsStore(root)
    const library = new PluginLibrary(root, store)
    const plugin = entry()
    const provider = {
      id: 'provider',
      name: 'Provider',
      provider: { type: 'copilot-token' as const },
    }
    await Promise.all([
      library.add([plugin]),
      store.updateGlobal((settings) => ({
        ...settings,
        appearance: 'dark',
        reduceTransparency: true,
        providers: [provider],
      })),
    ])
    expect(await store.global()).toMatchObject({
      appearance: 'dark',
      reduceTransparency: true,
      providers: [provider],
      plugins: [plugin],
    })
    await expect(library.add([plugin])).rejects.toThrow('already exists')
  })

  it('rejects plaintext fallback and restores credentials when YAML persistence fails', async () => {
    const root = await temporaryDirectory()
    const store = new SettingsStore(root)
    const plugin = entry()
    const insecure = new PluginLibrary(root, store, {
      ...cipher(),
      getSelectedStorageBackend: () => 'basic_text',
    })
    await expect(
      insecure.add([plugin], { [plugin.plugin.id]: { AUTH: 'synthetic-secret' } }),
    ).rejects.toThrow('No plaintext fallback')
    expect((await store.global()).plugins).toEqual([])
    const library = new PluginLibrary(root, store, cipher())
    const update = vi
      .spyOn(store, 'updateGlobal')
      .mockRejectedValueOnce(new Error('Settings write failed'))
    await expect(
      library.add([plugin], { [plugin.plugin.id]: { AUTH: 'synthetic-secret' } }),
    ).rejects.toThrow('Settings write failed')
    update.mockRestore()
    expect(await library.credentialNames()).toEqual({})
    expect((await store.global()).plugins).toEqual([])
    expect((await readdir(join(root, 'plugins'))).some((name) => name.endsWith('.tmp'))).toBe(false)
  })

  it('does not replace malformed registries or accept unrelated credentials', async () => {
    const root = await temporaryDirectory()
    const library = new PluginLibrary(root, new SettingsStore(root), cipher())
    const plugin = entry()
    await expect(
      library.add([plugin], { [plugin.plugin.id]: { OTHER: 'synthetic-secret' } }),
    ).rejects.toThrow('match')
    await library.add([plugin], { [plugin.plugin.id]: { AUTH: 'synthetic-secret' } })
    const path = join(root, 'plugins', 'credentials.json')
    await writeFile(path, 'broken registry')
    await expect(library.environment(plugin.plugin.id)).rejects.toThrow('Unable to read')
    expect(await readFile(path, 'utf8')).toBe('broken registry')
  })
})
