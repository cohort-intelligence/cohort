import { describe, expect, it } from 'vitest'
import { parse } from 'smol-toml'
import {
  codexAccountConfiguration,
  codexConfiguration,
} from '../../../../../src/main/agents/adapters/codex/provider'
import { codexRequest } from './test-support'
import { stringify } from 'smol-toml'

describe('Codex Provider boundary', () => {
  it('uses only the selected Responses endpoint and key, with no secrets in configuration', () => {
    const agent = {
      ...codexRequest().agent,
      apiKey: 'selected-fixture-key',
      reasoningEffort: 'max' as const,
    }
    const inherited = {
      PATH: 'keep',
      OPENAI_API_KEY: 'unselected-openai-key',
      OPENAI_BASE_URL: 'https://unselected.invalid',
      CODEX_HOME: 'native-home',
      CODEX_CONFIG: 'native-config',
      CODEX_AUTH_TOKEN: 'native-token',
      COHORT_CODEX_API_KEY: 'retired-key',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://unselected.invalid',
      ANTHROPIC_API_KEY: 'unrelated-key',
    }
    const before = JSON.stringify(inherited)
    const result = codexConfiguration(agent, 'isolated-home', inherited)
    expect(result.env).toMatchObject({
      PATH: 'keep',
      CODEX_HOME: 'isolated-home',
      COHORT_CODEX_API_KEY: agent.apiKey,
    })
    expect(result.env).not.toHaveProperty('OPENAI_API_KEY')
    expect(result.env).not.toHaveProperty('OPENAI_BASE_URL')
    expect(result.env).not.toHaveProperty('CODEX_AUTH_TOKEN')
    expect(result.env).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(JSON.stringify(inherited)).toBe(before)
    const config = parse(stringify(result.config))
    expect(JSON.stringify(config)).not.toContain(agent.apiKey)
    expect(config).toMatchObject({
      cli_auth_credentials_store: 'ephemeral',
      sandbox_mode: 'read-only',
      web_search: 'disabled',
      features: {
        shell_tool: false,
        hooks: false,
        goals: false,
        plugins: false,
        plugin_discovery_prefetch: false,
        daemon_auto_start: false,
        skip_host_skill_discovery: true,
        view_image: false,
      },
      model_providers: {
        cohort: {
          wire_api: 'responses',
          requires_openai_auth: false,
          env_key: 'COHORT_CODEX_API_KEY',
        },
      },
    })
  })

  it('does not send inherited native credentials to unauthenticated local Responses servers', () => {
    const result = codexConfiguration(codexRequest().agent, 'isolated-home', {
      OPENAI_API_KEY: 'native-key',
      CODEX_AUTH_TOKEN: 'native-token',
    })
    expect(result.env).not.toHaveProperty('COHORT_CODEX_API_KEY')
    expect(result.config.model_providers).not.toHaveProperty('cohort.env_key')
    expect(result.config.model_providers).toMatchObject({ cohort: { requires_openai_auth: false } })
  })

  it('disables native background plugin sync and daemon autostart for account checks', () => {
    const config = codexAccountConfiguration('cohort-native-test')
    expect(config.features).toMatchObject({
      plugins: false,
      plugin_discovery_prefetch: false,
      daemon_auto_start: false,
    })
  })

  it('requires a resolved key, even when the named variable is set in the parent', () => {
    const request = codexRequest()
    request.agent.provider = {
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      wireApi: 'responses',
      apiKeyEnv: 'SELECTED_KEY',
    }
    const inherited = { SELECTED_KEY: 'wrong-ambient-key' }
    expect(() => codexConfiguration(request.agent, 'home', inherited)).toThrow('SELECTED_KEY')
    expect(
      codexConfiguration(
        {
          ...request.agent,
          apiKey: 'configured-key',
          environment: { SELECTED_KEY: 'configured-key' },
        },
        'home',
        inherited,
      ).env,
    ).toMatchObject({
      SELECTED_KEY: 'configured-key',
      COHORT_CODEX_API_KEY: 'configured-key',
    })
    expect(() => codexConfiguration({ ...request.agent, apiKey: ' ' }, 'home', {})).toThrow(
      'SELECTED_KEY',
    )
    expect(() => codexConfiguration({ ...codexRequest().agent, apiKey: '' }, 'home', {})).toThrow(
      'API key is empty',
    )
  })

  it.each([
    { type: 'copilot' as const },
    { type: 'anthropic' as const, baseUrl: 'https://api.anthropic.com' },
    {
      type: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      wireApi: 'completions' as const,
    },
  ])('rejects incompatible Provider $type', (provider) => {
    expect(() => codexConfiguration({ ...codexRequest().agent, provider }, 'home', {})).toThrow(
      'OpenAI Responses connection',
    )
  })
})
