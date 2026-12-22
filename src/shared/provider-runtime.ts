import { MODEL_PROVIDER, type DirectModelProvider, type ModelProvider } from './model-provider'
import type { ProviderProfile } from './provider-profiles'
import { HARNESS_KIND, type HarnessKind } from './team-values'

export const CURSOR_DEFAULT_EFFORT_ERROR = "Cursor uses the model's default reasoning effort."
export const GEMINI_DEFAULT_EFFORT_ERROR = "Gemini uses the model's default reasoning effort."

export function providerRuntime(provider: DirectModelProvider): HarnessKind {
  switch (provider.type) {
    case MODEL_PROVIDER.openai:
      return provider.wireApi === 'responses' ? HARNESS_KIND.codex : HARNESS_KIND.copilot
    case MODEL_PROVIDER.anthropic:
      return HARNESS_KIND.claudeCode
    case MODEL_PROVIDER.copilotToken:
      return HARNESS_KIND.copilot
    case MODEL_PROVIDER.geminiApi:
      return HARNESS_KIND.gemini
    case MODEL_PROVIDER.cursorApi:
      return HARNESS_KIND.cursor
    default:
      return provider.type
  }
}

export function providerDefinition(
  provider: ModelProvider,
  profiles: readonly ProviderProfile[] = [],
): DirectModelProvider {
  if (provider.type !== MODEL_PROVIDER.profile) return provider
  const profile = profiles.find((entry) => entry.id === provider.id)
  if (!profile)
    throw new Error(
      `Provider connection "${provider.id}" is unavailable. Configure it in Providers.`,
    )
  return profile.provider
}

export function providerLabel(
  provider: ModelProvider | DirectModelProvider,
  profiles: readonly ProviderProfile[] = [],
): string {
  switch (provider.type) {
    case MODEL_PROVIDER.profile:
      return (
        profiles.find((entry) => entry.id === provider.id)?.name ?? `${provider.id} (unavailable)`
      )
    case MODEL_PROVIDER.copilot:
      return 'GitHub Copilot'
    case MODEL_PROVIDER.codex:
      return 'Codex'
    case MODEL_PROVIDER.claudeCode:
      return 'Claude Code'
    case MODEL_PROVIDER.gemini:
      return 'Google Gemini'
    case MODEL_PROVIDER.cursor:
      return 'Cursor (Preview)'
    case MODEL_PROVIDER.cursorApi:
      return 'Cursor · API Key'
    case MODEL_PROVIDER.openai:
      return provider.wireApi === 'responses' ? 'Codex · Responses' : 'OpenAI Chat Completions'
    case MODEL_PROVIDER.anthropic:
      return 'Claude Code · Anthropic Messages'
    case MODEL_PROVIDER.copilotToken:
      return 'GitHub Copilot · Token'
    case MODEL_PROVIDER.geminiApi:
      return 'Google Gemini · API Key'
  }
}
