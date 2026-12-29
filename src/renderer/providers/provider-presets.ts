import {
  ANTHROPIC_AUTH_ENV,
  ANTHROPIC_ENDPOINT,
  GEMINI_ENDPOINT,
  MODEL_PROVIDER,
  OPENAI_ENDPOINT,
  providerCredentialName,
  type CustomModelProvider,
  type NativeModelProviderKind,
} from '../../shared/model-provider'
import { providerRuntime } from '../../shared/provider-runtime'
import type { VendorLogoId } from './ProviderLogo'

export type CustomHarnessId = NativeModelProviderKind

export interface ProviderPresetVariable {
  name: string
  value?: string
}

// A preset is only the draft a new connection starts from. Saving produces an
// ordinary connection of its protocol; nothing else is keyed by the preset.
export interface ProviderPreset {
  harness: CustomHarnessId
  label: string
  logo: VendorLogoId
  preview?: boolean
  provider: CustomModelProvider
  environment?: readonly ProviderPresetVariable[]
}

export interface EnvironmentShorthand {
  name: string
  value: string
  description: string
}

// Anthropic-compatible services reached through the Claude Code harness. They
// stay marked as previews until Skills, MCP and project tools are verified end
// to end against the real service. Each lists models on its OpenAI-compatible
// path, on the same origin as its Messages endpoint.
const compatible = (
  label: string,
  logo: VendorLogoId,
  baseUrl: string,
  catalogUrl: string,
): ProviderPreset => ({
  harness: MODEL_PROVIDER.claudeCode,
  label,
  logo,
  preview: true,
  provider: { type: 'anthropic', baseUrl, catalogUrl },
  environment: [{ name: ANTHROPIC_AUTH_ENV.bearer }],
})

const OLLAMA_ENDPOINT = 'http://127.0.0.1:11434/v1'

export const providerPresets = {
  claude: {
    harness: MODEL_PROVIDER.claudeCode,
    label: 'Anthropic',
    logo: MODEL_PROVIDER.claudeCode,
    provider: { type: 'anthropic', baseUrl: ANTHROPIC_ENDPOINT },
  },
  zhipu: compatible(
    'Zhipu GLM',
    'zhipu',
    'https://open.bigmodel.cn/api/anthropic',
    'https://open.bigmodel.cn/api/paas/v4',
  ),
  deepseek: compatible(
    'DeepSeek',
    'deepseek',
    'https://api.deepseek.com/anthropic',
    'https://api.deepseek.com',
  ),
  minimax: compatible(
    'MiniMax',
    'minimax',
    'https://api.minimax.cn/anthropic',
    'https://api.minimax.cn/v1',
  ),
  kimi: compatible(
    'Kimi (Moonshot)',
    'kimi',
    'https://api.moonshot.cn/anthropic',
    'https://api.moonshot.cn/v1',
  ),
  bailian: compatible(
    'Alibaba Bailian',
    'bailian',
    'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    'https://coding.dashscope.aliyuncs.com/v1',
  ),
  codex: {
    harness: MODEL_PROVIDER.codex,
    label: 'OpenAI Responses',
    logo: MODEL_PROVIDER.codex,
    provider: {
      type: 'openai',
      wireApi: 'responses',
      baseUrl: OPENAI_ENDPOINT,
      apiKeyEnv: 'OPENAI_API_KEY',
    },
  },
  codexOllama: {
    harness: MODEL_PROVIDER.codex,
    label: 'Ollama',
    logo: 'ollama',
    provider: {
      type: 'openai',
      wireApi: 'responses',
      baseUrl: OLLAMA_ENDPOINT,
    },
  },
  gemini: {
    harness: MODEL_PROVIDER.gemini,
    label: 'Google Gemini',
    logo: MODEL_PROVIDER.gemini,
    preview: true,
    provider: { type: 'gemini-api', baseUrl: GEMINI_ENDPOINT },
  },
  cursor: {
    harness: MODEL_PROVIDER.cursor,
    label: 'Cursor',
    logo: MODEL_PROVIDER.cursor,
    preview: true,
    provider: { type: 'cursor-api' },
  },
  copilot: {
    harness: MODEL_PROVIDER.copilot,
    label: 'GitHub Copilot token',
    logo: MODEL_PROVIDER.copilot,
    provider: { type: 'copilot-token' },
  },
  openai: {
    harness: MODEL_PROVIDER.copilot,
    label: 'Ollama / OpenAI Chat',
    logo: 'ollama',
    provider: { type: 'openai', wireApi: 'completions', baseUrl: OLLAMA_ENDPOINT },
  },
} satisfies Record<string, ProviderPreset>

export type ProviderPresetId = keyof typeof providerPresets

// Matches the official harnesses in Built-in accounts, in the same order.
export const customHarnesses = {
  [MODEL_PROVIDER.codex]: {
    label: 'Codex',
    defaultPreset: 'codex',
  },
  [MODEL_PROVIDER.claudeCode]: {
    label: 'Claude Code',
    defaultPreset: 'claude',
  },
  [MODEL_PROVIDER.gemini]: {
    label: 'Google Gemini',
    defaultPreset: 'gemini',
  },
  [MODEL_PROVIDER.copilot]: {
    label: 'GitHub Copilot',
    defaultPreset: 'copilot',
  },
  [MODEL_PROVIDER.cursor]: { label: 'Cursor (Preview)', defaultPreset: 'cursor' },
} as const satisfies Record<CustomHarnessId, { label: string; defaultPreset: ProviderPresetId }>

export const claudeCredentialShorthands: readonly EnvironmentShorthand[] = [
  { name: ANTHROPIC_AUTH_ENV['api-key'], value: '', description: 'API key' },
  { name: ANTHROPIC_AUTH_ENV.bearer, value: '', description: 'Bearer token' },
]

export const harnessEnvironmentShorthands: Record<
  CustomHarnessId,
  readonly EnvironmentShorthand[]
> = {
  [MODEL_PROVIDER.codex]: [],
  [MODEL_PROVIDER.claudeCode]: [
    {
      name: 'API_TIMEOUT_MS',
      value: '300000',
      description: 'Request timeout in milliseconds',
    },
    {
      name: 'CLAUDE_CODE_MAX_RETRIES',
      value: '3',
      description: 'Maximum request retries',
    },
    {
      name: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
      value: '128000',
      description: 'Auto-compact token window',
    },
  ],
  [MODEL_PROVIDER.gemini]: [],
  [MODEL_PROVIDER.copilot]: [],
  [MODEL_PROVIDER.cursor]: [],
}

export function isCustomHarnessId(value: string): value is CustomHarnessId {
  return Object.hasOwn(customHarnesses, value)
}

export function isProviderPresetId(value: string): value is ProviderPresetId {
  return Object.hasOwn(providerPresets, value)
}

export function harnessForProvider(provider: CustomModelProvider): CustomHarnessId {
  return providerRuntime(provider)
}

export function presetsForHarness(
  harness: CustomHarnessId,
): Array<{ id: ProviderPresetId; preset: ProviderPreset }> {
  return (Object.entries(providerPresets) as [ProviderPresetId, ProviderPreset][])
    .filter(([, preset]) => preset.harness === harness)
    .map(([id, preset]) => ({ id, preset }))
}

export function environmentVariablesForPreset(
  preset: ProviderPreset,
): Array<{ name: string; value: string }> {
  if (preset.environment)
    return preset.environment.map(({ name, value }) => ({ name, value: value ?? '' }))
  const key = providerCredentialName(preset.provider)
  return key ? [{ name: key, value: '' }] : []
}

const endpoint = (value: string) => value.trim().replace(/\/+$/, '').toLowerCase()

// Labels a saved connection by what it is, never by a stored preset name.
export function providerPresetFor(provider: CustomModelProvider): ProviderPresetId {
  switch (provider.type) {
    case 'openai':
      if (provider.wireApi !== 'responses') return 'openai'
      return endpoint(provider.baseUrl) === endpoint(OLLAMA_ENDPOINT) ? 'codexOllama' : 'codex'
    case 'anthropic': {
      const match = Object.entries(providerPresets).find(
        ([, preset]) =>
          preset.provider.type === 'anthropic' &&
          endpoint(preset.provider.baseUrl) === endpoint(provider.baseUrl),
      )?.[0]
      return match && isProviderPresetId(match) ? match : 'claude'
    }
    case 'copilot-token':
      return 'copilot'
    case 'cursor-api':
      return 'cursor'
    case 'gemini-api':
      return 'gemini'
  }
}
