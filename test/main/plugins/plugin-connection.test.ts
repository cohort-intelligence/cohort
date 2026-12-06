import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { testCredentialCipher } from '../../support/credential-cipher'
import { agentRequest } from '../../support/agent-runtime'
import { resolveAgentPlugins } from '../../../src/main/agents/runtime/plugins'
import { pluginProvider } from '../../../src/main/tools/mcp/plugin-provider'
import { resolvePluginEnvironment } from '../../../src/main/plugins/plugin-connection'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { mcpPluginSchema, type McpPlugin } from '../../../src/shared/plugin-library'

function stdio(): McpPlugin {
  return mcpPluginSchema.parse({
    id: randomUUID(),
    name: 'Source connection',
    enabled: true,
    type: 'mcp',
    transport: 'stdio',
    command: 'node',
    args: [],
    url: '',
    environment: ['TARGET'],
    environmentAliases: { TARGET: 'SOURCE' },
    cwd: 'server-directory',
  })
}

describe('Imported MCP connection semantics', () => {
  it('uses declared aliases and cwd in both guarded providers and SDK-independent bindings', async () => {
    const directory = await temporaryDirectory()
    const plugin = stdio()
    expect(resolvePluginEnvironment(plugin, {}, { SOURCE: 'synthetic-environment-value' })).toEqual(
      { TARGET: 'synthetic-environment-value' },
    )
    expect(
      resolvePluginEnvironment(
        plugin,
        { TARGET: 'synthetic-saved-value' },
        { SOURCE: 'synthetic-other-value' },
      ),
    ).toEqual({ TARGET: 'synthetic-saved-value' })
    const provider = pluginProvider(plugin, directory, { TARGET: 'synthetic-saved-value' })
    expect(provider.connection).toMatchObject({
      type: 'stdio',
      directory: join(directory, 'server-directory'),
      environment: { TARGET: 'synthetic-saved-value' },
    })
    expect(provider.permission('anything')).toBe('ask')
    if (provider.connection.type !== 'stdio') throw new Error('Expected a stdio provider.')
    expect(provider.connection.environment).not.toHaveProperty('SOURCE')
    vi.stubEnv('SOURCE', 'synthetic-environment-value')
    try {
      const result = await resolveAgentPlugins(
        agentRequest({
          directory,
          access: { readOnly: false, scope: [], allowedHostTools: [] },
          plugins: [plugin],
        }),
      )
      expect(result.mcpServers[plugin.id]).toMatchObject({
        workingDirectory: join(directory, 'server-directory'),
        env: { TARGET: 'synthetic-environment-value' },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    expect(() => resolvePluginEnvironment(plugin, {}, {})).toThrow('variable SOURCE')
  })

  it('does not treat inherited object properties as configured environment values', () => {
    const plugin = { ...stdio(), environment: ['constructor'], environmentAliases: undefined }
    expect(() => resolvePluginEnvironment(plugin, {}, {})).toThrow('variable constructor')
    expect(
      resolvePluginEnvironment(plugin, { constructor: 'synthetic-declared-value' }, {}),
    ).toEqual({
      constructor: 'synthetic-declared-value',
    })
  })

  it('adds Authorization prefixes once while keeping stored values separate and redaction scoped', () => {
    const plugin = mcpPluginSchema.parse({
      ...stdio(),
      transport: 'http',
      cwd: undefined,
      command: '',
      args: [],
      environment: [],
      environmentAliases: undefined,
      url: 'https://example.invalid/mcp',
      headerEnvironment: { Authorization: 'TOKEN' },
      headerPrefixes: { Authorization: 'Bearer ' },
    })
    const provider = pluginProvider(plugin, 'unused', { TOKEN: 'synthetic-bearer-value' })
    expect(provider.connection).toMatchObject({
      headers: { Authorization: 'Bearer synthetic-bearer-value' },
    })
    expect(provider.redactionSecrets).toEqual(['synthetic-bearer-value'])
  })

  it('binds encrypted credentials to cwd, environment aliases and header prefixes before decrypting', async () => {
    const directory = await temporaryDirectory()
    const store = new SettingsStore(directory)
    const cipher = testCredentialCipher()
    const library = new PluginLibrary(directory, store, cipher)
    const local = stdio()
    const remote = mcpPluginSchema.parse({
      ...stdio(),
      transport: 'http',
      cwd: undefined,
      command: '',
      args: [],
      environment: [],
      environmentAliases: undefined,
      url: 'https://example.invalid/mcp',
      headerEnvironment: { Authorization: 'TOKEN' },
      headerPrefixes: { Authorization: 'Bearer ' },
    })
    await library.add(
      [
        { plugin: local, source: { type: 'manual', location: local.command }, addedAt: 1 },
        { plugin: remote, source: { type: 'manual', location: remote.url }, addedAt: 1 },
      ],
      {
        [local.id]: { TARGET: 'synthetic-scoped-value' },
        [remote.id]: { TOKEN: 'synthetic-scoped-token' },
      },
    )
    const decrypt = vi.spyOn(cipher, 'decryptString')
    for (const actual of [
      { ...local, cwd: 'different-directory' },
      { ...local, environmentAliases: { TARGET: 'DIFFERENT_SOURCE' } },
      { ...remote, headerPrefixes: { Authorization: 'Basic ' as const } },
    ])
      await expect(library.environment(actual.id, actual)).rejects.toThrow('credential binding')
    expect(decrypt).not.toHaveBeenCalled()
    expect(await library.environment(local.id, local)).toEqual({ TARGET: 'synthetic-scoped-value' })
  })
})
