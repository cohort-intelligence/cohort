import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { version as packageVersion } from '../../../../../package.json'
import { agentRequest } from '../../../../support/agent-runtime'
import {
  ANTHROPIC_BASE_URL,
  claudeEffort,
  claudeEnvironment,
} from '../../../../../src/main/agents/adapters/claude/provider'

describe('Claude Code Provider isolation', () => {
  it('uses native official login without inheriting stale keys, OAuth or endpoint overrides', () => {
    const inherited = {
      PATH: 'keep-path',
      HOME: 'keep-home',
      HTTPS_PROXY: 'keep-proxy',
      UNRELATED: 'keep-value',
      ANTHROPIC_API_KEY: 'stale',
      ANTHROPIC_AUTH_TOKEN: 'stale',
      ANTHROPIC_BASE_URL: 'https://uppercase-wrong.invalid',
      anthropic_base_url: 'https://wrong.invalid',
      CLAUDE_CODE_OAUTH_TOKEN: 'stale',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
      CLAUDE_CONFIG_DIR: 'external-account',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: 'external-keychain',
      CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: '9',
      CLAUDE_CODE_EXTRA_BODY: '{"model":"wrong"}',
      CLAUDECODE: '1',
      AGENT_PROXY_AUTH_TOKEN: 'stale',
    }
    const env = claudeEnvironment(
      { ...agentRequest().agent, provider: { type: 'claude-code' } },
      inherited,
      'cohort-account',
    )
    expect(env).toMatchObject({
      PATH: 'keep-path',
      HOME: join('cohort-account', 'home'),
      CLAUDE_CONFIG_DIR: 'cohort-account',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: 'cohort-account',
      ANTHROPIC_BASE_URL,
      CLAUDE_AGENT_SDK_CLIENT_APP: `cohort-desktop/${packageVersion}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    })
    expect(JSON.stringify(env)).not.toMatch(/stale|wrong\.invalid|external-|keep-home|keep-proxy/)
    expect(inherited.ANTHROPIC_API_KEY).toBe('stale')
  })

  it('passes a selected Anthropic endpoint and resolved key only to the child', () => {
    const agent = agentRequest().agent
    const env = claudeEnvironment(
      {
        ...agent,
        provider: {
          type: 'anthropic',
          baseUrl: 'https://claude.example.invalid/v1/',
          apiKeyEnv: 'SELECTED_KEY',
        },
        apiKey: 'resolved-key',
        environment: { SELECTED_KEY: 'resolved-key', PROVIDER_FEATURE: 'selected-feature' },
      },
      {
        SELECTED_KEY: 'env-key',
        ANTHROPIC_API_KEY: 'wrong-key',
        ANTHROPIC_AUTH_TOKEN: 'wrong-token',
        CLAUDE_CODE_OAUTH_TOKEN: 'wrong-oauth',
        ANTHROPIC_BASE_URL: 'https://wrong.invalid',
        CLAUDE_CONFIG_DIR: 'native-account',
      },
      'isolated-config',
    )
    expect(env.ANTHROPIC_BASE_URL).toBe('https://claude.example.invalid/v1')
    expect(env.ANTHROPIC_API_KEY).toBe('resolved-key')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CONFIG_DIR).toBe('isolated-config')
    expect(env.SELECTED_KEY).toBe('resolved-key')
    expect(env.PROVIDER_FEATURE).toBe('selected-feature')
    expect(process.env.ANTHROPIC_API_KEY).not.toBe('resolved-key')
  })

  it('maps a named secret to bearer authentication without inheriting another key', () => {
    const env = claudeEnvironment(
      {
        ...agentRequest().agent,
        provider: {
          type: 'anthropic',
          baseUrl: 'https://gateway.example.invalid',
          authType: 'bearer',
          apiKeyEnv: 'SELECTED_TOKEN',
        },
        apiKey: 'synthetic-selected-token',
        environment: { SELECTED_TOKEN: 'synthetic-selected-token' },
      },
      {
        SELECTED_TOKEN: 'unrelated-token',
        ANTHROPIC_API_KEY: 'unrelated-key',
        ANTHROPIC_AUTH_TOKEN: 'unrelated-token',
        CLAUDE_CODE_OAUTH_TOKEN: 'unrelated-oauth',
      },
      'isolated-config',
    )
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('synthetic-selected-token')
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  it.each([
    { type: 'copilot' as const },
    { type: 'openai' as const, baseUrl: 'https://openai.invalid', wireApi: 'responses' as const },
    { type: 'profile' as const, id: 'unresolved' },
  ])('explicitly rejects incompatible or unresolved Provider $type', (provider) => {
    expect(() => claudeEnvironment({ ...agentRequest().agent, provider }, {})).toThrow(
      'not supported',
    )
  })

  it.each([
    'file:///private',
    'https://user:secret@example.invalid',
    'https://example.invalid?key=secret',
    'https://example.invalid#fragment',
  ])('rejects invalid endpoint %s', (baseUrl) => {
    expect(() =>
      claudeEnvironment(
        {
          ...agentRequest().agent,
          apiKey: 'key',
          provider: { type: 'anthropic', baseUrl },
        },
        {},
      ),
    ).toThrow('HTTP(S)')
  })

  it('passes a saved compaction window to the child without inheriting model routing', () => {
    const env = claudeEnvironment(
      {
        ...agentRequest().agent,
        provider: {
          type: 'anthropic',
          baseUrl: 'https://vendor.example.invalid/anthropic',
          catalogUrl: 'https://vendor.example.invalid/v1',
          authType: 'bearer',
        },
        apiKey: 'resolved-token',
        environment: {
          ANTHROPIC_AUTH_TOKEN: 'resolved-token',
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: '512000',
        },
      },
      {
        ANTHROPIC_MODEL: 'inherited-model',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'inherited-haiku',
        ANTHROPIC_SMALL_FAST_MODEL: 'inherited-fast',
        CLAUDE_CODE_SUBAGENT_MODEL: 'inherited-subagent',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1',
      },
      'isolated-config',
    )
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('512000')
    expect(env.ANTHROPIC_BASE_URL).toBe('https://vendor.example.invalid/anthropic')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('resolved-token')
    expect(JSON.stringify(env)).not.toContain('inherited-')
    expect(JSON.stringify(env)).not.toContain('vendor.example.invalid/v1')
  })

  it('does not send native login credentials to custom endpoints', () => {
    expect(() =>
      claudeEnvironment(
        {
          ...agentRequest().agent,
          provider: { type: 'anthropic', baseUrl: 'https://custom.invalid' },
        },
        {
          ANTHROPIC_API_KEY: 'global-key',
          ANTHROPIC_AUTH_TOKEN: 'global-auth-token',
          CLAUDE_CODE_OAUTH_TOKEN: 'global-oauth-token',
        },
      ),
    ).toThrow('requires its own API key')
  })

  it('fails on a missing selected environment variable or empty resolved key', () => {
    expect(() =>
      claudeEnvironment(
        {
          ...agentRequest().agent,
          provider: { type: 'anthropic', baseUrl: ANTHROPIC_BASE_URL, apiKeyEnv: 'MISSING_KEY' },
        },
        { MISSING_KEY: 'ambient-key-is-not-a-configured-key' },
        'isolated-config',
      ),
    ).toThrow('MISSING_KEY')
    expect(() => claudeEnvironment({ ...agentRequest().agent, apiKey: ' ' }, {})).toThrow('empty')
  })

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'passes the supported %s reasoning override',
    (reasoningEffort) => {
      expect(claudeEffort({ ...agentRequest().agent, reasoningEffort })).toBe(reasoningEffort)
    },
  )

  it('requires an explicit model for reasoning overrides', () => {
    expect(() =>
      claudeEffort({ ...agentRequest().agent, model: null, reasoningEffort: 'high' }),
    ).toThrow('model ID')
  })
})
