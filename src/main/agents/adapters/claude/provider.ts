import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { version as clientVersion } from '../../../../../package.json'
import type { AgentRequest } from '../../runtime/interfaces/runtime'
import { reasoningEffortSchema } from '../../../../shared/contracts'
import {
  isolatedProviderEnvironment,
  providerProcessEnvironment,
} from '../../../providers/environment'

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com'

export function claudeEnvironment(
  agent: AgentRequest['agent'],
  inherited: NodeJS.ProcessEnv,
  isolatedConfig?: string,
): NonNullable<Options['env']> {
  const provider = agent.provider
  const native = provider?.type === 'claude-code'
  if (provider && provider.type !== 'anthropic' && !native)
    throw new Error(
      `The Claude Code harness requires an Anthropic-compatible Provider; "${provider.type}" is not supported. Resolve Provider profiles before invoking the harness.`,
    )
  const endpoint = provider?.type === 'anthropic' ? provider : undefined
  const baseUrl = endpoint?.baseUrl ?? ANTHROPIC_BASE_URL
  const url = new URL(baseUrl)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    baseUrl.includes('?') ||
    baseUrl.includes('#') ||
    /[\u0000-\u0020\u007f]/.test(baseUrl)
  )
    throw new Error('Use an HTTP(S) Anthropic endpoint without credentials, query or fragment.')
  if (native && agent.apiKey !== undefined)
    throw new Error('The native Claude Code account cannot use a Provider API key.')
  const apiKey = agent.apiKey
  if (endpoint?.apiKeyEnv && !apiKey?.trim())
    throw new Error(`The Anthropic Provider requires environment variable ${endpoint.apiKeyEnv}.`)
  if (apiKey !== undefined && !apiKey.trim())
    throw new Error('The Anthropic Provider API key is empty.')
  if (native && !isolatedConfig)
    throw new Error('Claude Code requires a private cohort account directory.')
  if (endpoint && (!apiKey || !isolatedConfig))
    throw new Error(
      'A custom Anthropic endpoint requires its own API key; native login is only used with the official Anthropic endpoint.',
    )

  // env replaces the child environment in this SDK. Never change the host process
  // or let inherited endpoint, OAuth, cloud-provider, model or config overrides win.
  const values = endpoint ? agent.environment : undefined
  const env = isolatedConfig
    ? isolatedProviderEnvironment(inherited, isolatedConfig, values)
    : providerProcessEnvironment(inherited, values)
  if (isolatedConfig) {
    env.CLAUDE_CONFIG_DIR = isolatedConfig
    // Claude also derives its macOS Keychain service from the secure storage directory.
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR = isolatedConfig
  }
  if (endpoint) {
    // Keep an alternative auth variable out of the child when mapping a named secret.
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
  }
  env.ANTHROPIC_BASE_URL = url.href.replace(/\/$/, '')
  if (apiKey)
    env[endpoint?.authType === 'bearer' ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY'] = apiKey
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `cohort-desktop/${clientVersion}`
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  return env
}

export function claudeEffort(agent: AgentRequest['agent']): Options['effort'] {
  if (agent.reasoningEffort == null) return undefined
  const effort = reasoningEffortSchema.safeParse(agent.reasoningEffort)
  if (!effort.success) throw new Error('This reasoning effort is not supported by Claude Code.')
  if (!agent.model?.trim()) throw new Error('Explicit reasoning effort requires a model ID.')
  return effort.data
}
