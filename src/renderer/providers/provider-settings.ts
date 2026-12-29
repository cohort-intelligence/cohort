import { errorMessage } from '../../shared/contracts'
import {
  MODEL_PROVIDER,
  type ModelProvider,
  type ProviderProfile,
} from '../../shared/model-provider'
import { providerDefinition } from '../../shared/provider-runtime'
import type { HarnessKind } from '../../shared/team-values'

export function resolveProvider(provider: ModelProvider, profiles: readonly ProviderProfile[]) {
  if (provider.type === MODEL_PROVIDER.profile && !profiles.some(({ id }) => id === provider.id))
    return null
  return providerDefinition(provider, profiles)
}

export function safeProviderError(error: unknown): string {
  return errorMessage(error)
    .replace(/^Error invoking remote method 'cohort:save-provider': Error: /, '')
    .slice(0, 2048)
}

export function runtimeImageGuidance(
  runtime: HarnessKind | undefined,
  images: readonly unknown[],
  model: { supportsVision?: boolean } | undefined,
): string | null {
  if (!images.length) return null
  if (runtime === 'claude-code') return 'Claude Code does not support image attachments.'
  if (model?.supportsVision === false) return 'This model does not support image attachments.'
  return null
}
