import { randomUUID } from 'node:crypto'
import type { AgentRequest } from '../../runtime/interfaces/runtime'
import { directModelProviderSchema } from '../../../../shared/model-provider'
import { reasoningEffortSchema } from '../../../../shared/contracts'
import { isolatedProviderEnvironment } from '../../../providers/environment'

export const CODEX_API_KEY_ENV = 'COHORT_CODEX_API_KEY'
export const CODEX_PROVIDER = 'cohort'
export const CODEX_NATIVE_PROVIDER = 'cohort-native'

type ConfigValue = string | boolean | number | ConfigValue[] | { [key: string]: ConfigValue }

function tomlValue(value: ConfigValue): string {
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(',')}]`
  if (typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, item]) => `${JSON.stringify(key)}=${tomlValue(item)}`)
      .join(',')}}`
  return JSON.stringify(value)
}

export function codexConfigOverrides(config: Record<string, ConfigValue>): string[] {
  return Object.entries(config).map(([key, value]) => `${key}=${tomlValue(value)}`)
}

function guardedConfiguration(native: boolean) {
  return {
    model_provider: native ? CODEX_NATIVE_PROVIDER : CODEX_PROVIDER,
    approval_policy: 'on-request',
    sandbox_mode: 'read-only',
    // Codex namespaces its keyring entry by CODEX_HOME. Do not fall back to auth.json.
    cli_auth_credentials_store: native ? 'keyring' : 'ephemeral',
    project_doc_max_bytes: 0,
    instructions: '',
    developer_instructions: '',
    web_search: 'disabled',
    mcp_servers: {},
    features: {
      shell_tool: false,
      view_image: false,
      image_generation: false,
      multi_agent: false,
      multi_agent_v2: false,
      hooks: false,
      skip_host_skill_discovery: true,
      apps: false,
      goals: false,
      memories: false,
      plugins: false,
      plugin_discovery_prefetch: false,
      daemon_auto_start: false,
      remote_plugin: false,
      remote_control: false,
      tool_suggest: false,
    },
    tools: {
      update_plan: { enabled: false },
      experimental_request_user_input: { enabled: false },
    },
    skills: { include_instructions: false },
    analytics: { enabled: false },
  }
}

export function codexAccountConfiguration(provider = `${CODEX_NATIVE_PROVIDER}-${randomUUID()}`) {
  return {
    ...guardedConfiguration(true),
    model_provider: provider,
    chatgpt_base_url: 'https://chatgpt.com/backend-api/',
    model_providers: {
      [provider]: {
        name: 'cohort native ChatGPT',
        base_url: 'https://chatgpt.com/backend-api/codex',
        wire_api: 'responses',
        requires_openai_auth: true,
        supports_websockets: false,
      },
    },
  }
}

export function codexEnvironment(
  home: string,
  inherited: NodeJS.ProcessEnv,
  values?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env = isolatedProviderEnvironment(inherited, home, values)
  env.CODEX_HOME = home
  env.RUST_LOG = 'error'
  env.OTEL_SDK_DISABLED = 'true'
  return env
}

export function codexConfiguration(
  agent: AgentRequest['agent'],
  home: string,
  inherited: NodeJS.ProcessEnv,
  accountHome?: string,
) {
  const provider = directModelProviderSchema.parse(agent.provider)
  if (provider.type !== 'codex' && (provider.type !== 'openai' || provider.wireApi !== 'responses'))
    throw new Error('Codex requires its official account or an OpenAI Responses connection.')
  const native = provider.type === 'codex'
  const model = agent.model?.trim()
  if (!model) throw new Error('Codex requires an explicit non-empty model ID.')
  const effort =
    agent.reasoningEffort == null ? undefined : reasoningEffortSchema.parse(agent.reasoningEffort)
  if (native && agent.apiKey !== undefined)
    throw new Error('The native Codex account cannot use a Provider API key.')
  const apiKeyEnv = provider.type === 'openai' ? provider.apiKeyEnv : undefined
  const apiKey = agent.apiKey
  if (apiKeyEnv && !apiKey?.trim())
    throw new Error(`The Codex Provider requires environment variable ${apiKeyEnv}.`)
  if (apiKey !== undefined && !apiKey.trim())
    throw new Error('The Codex Provider API key is empty.')

  if (native && !accountHome) throw new Error('Codex requires a private cohort account directory.')
  const env = codexEnvironment(
    native ? accountHome! : home,
    inherited,
    native ? undefined : agent.environment,
  )
  if (apiKey) env[CODEX_API_KEY_ENV] = apiKey
  const config =
    provider.type === 'openai'
      ? {
          ...guardedConfiguration(false),
          model_providers: {
            [CODEX_PROVIDER]: {
              name: 'cohort Responses Provider',
              base_url: provider.baseUrl.replace(/\/$/, ''),
              wire_api: 'responses',
              requires_openai_auth: false,
              supports_websockets: false,
              ...(apiKey ? { env_key: CODEX_API_KEY_ENV } : {}),
            },
          },
        }
      : codexAccountConfiguration()
  return {
    model,
    modelProvider: config.model_provider,
    effort,
    env,
    native,
    config: {
      ...config,
      model,
      ...(effort ? { model_reasoning_effort: effort } : {}),
    },
  }
}
