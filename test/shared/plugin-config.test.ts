import { describe, expect, it } from 'vitest'
import { parseMcpConfiguration } from '../../src/shared/plugin-config'
import { globalSettingsSchema } from '../../src/shared/settings'
import { mcpPluginSchema } from '../../src/shared/plugin-library'

describe('MCP configuration onboarding', () => {
  it('imports multiple servers and separates literal credentials from definitions', () => {
    const drafts = parseMcpConfiguration(
      JSON.stringify({
        mcpServers: {
          Local: {
            command: 'node',
            args: ['server.mjs'],
            env: { API_KEY: 'synthetic-local-key', WORKSPACE: '${WORKSPACE}' },
          },
          Remote: {
            type: 'streamable-http',
            url: 'https://example.invalid/mcp',
            headers: { Authorization: 'Bearer synthetic-remote-key', 'X-Account': '${ACCOUNT}' },
          },
        },
      }),
    )
    expect(drafts).toHaveLength(2)
    expect(drafts[0]!.plugin).toMatchObject({
      transport: 'stdio',
      environment: ['API_KEY', 'WORKSPACE'],
    })
    expect(drafts[0]!.credentials).toEqual({ API_KEY: 'synthetic-local-key' })
    expect(drafts[1]!.plugin).toMatchObject({
      transport: 'http',
      headerEnvironment: { Authorization: 'COHORT_PLUGIN_AUTHORIZATION', 'X-Account': 'ACCOUNT' },
    })
    expect(drafts[1]!.credentials).toEqual({
      COHORT_PLUGIN_AUTHORIZATION: 'Bearer synthetic-remote-key',
    })
    expect(JSON.stringify(drafts.map((draft) => draft.plugin))).not.toContain('synthetic-')
  })

  it.each([
    'not json',
    '[]',
    '{"mcpServers":{}}',
    '{"mcpServers":{},"otherSettings":true}',
    '{"type":"sse","url":"https://example.invalid"}',
    '{"command":"node","args":[1]}',
    '{"command":"node","url":"https://example.invalid"}',
    '{"command":"node","env":{"INVALID-NAME":"value"}}',
    '{"url":"https://example.invalid","headers":{"X-Test":"a","X_Test":"b"}}',
    '{"url":"https://example.invalid","unknownOption":true}',
  ])('rejects unsupported configurations explicitly: %s', (input) => {
    expect(() => parseMcpConfiguration(input)).toThrow()
  })

  it.each([
    'https://user:password@example.invalid/mcp',
    'https://example.invalid/mcp?api_key=synthetic-key',
    'file:///tmp/server',
    'not a url',
  ])('rejects credential-bearing or invalid service addresses: %s', (url) => {
    expect(() => parseMcpConfiguration(JSON.stringify({ url }))).toThrow()
  })

  it('keeps the library strict and excludes credential values from settings', () => {
    const plugin = parseMcpConfiguration('{"url":"https://example.invalid/mcp"}')[0]!.plugin
    const entry = { plugin, source: { type: 'manual', location: plugin.url }, addedAt: 1 }
    expect(globalSettingsSchema.parse({ version: 1, plugins: [entry] }).plugins).toEqual([entry])
    expect(globalSettingsSchema.safeParse({ version: 1, plugins: [entry, entry] }).success).toBe(
      false,
    )
    expect(
      globalSettingsSchema.safeParse({
        version: 1,
        plugins: [{ ...entry, credentials: { TOKEN: 'synthetic-key' } }],
      }).success,
    ).toBe(false)
    expect(
      mcpPluginSchema.safeParse({ ...plugin, headerEnvironment: { Authorization: 'bad-variable' } })
        .success,
    ).toBe(false)
  })
})
