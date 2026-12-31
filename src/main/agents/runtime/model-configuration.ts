import { reasoningEffortSchema } from '../../../shared/contracts'
import type { AgentModel, AgentRequest } from './interfaces/runtime'
import { MODEL_PROVIDER } from '../../../shared/model-provider'
import { catalogModel } from '../../../shared/model-connections'
import {
  CURSOR_DEFAULT_EFFORT_ERROR,
  GEMINI_DEFAULT_EFFORT_ERROR,
} from '../../../shared/provider-runtime'

export function validateAgentModel(
  agent: Pick<AgentRequest['agent'], 'model' | 'reasoningEffort' | 'provider' | 'contextTier'>,
  models: AgentModel[],
  runtimeName = 'connected runtime',
): void {
  if (agent.provider?.type === MODEL_PROVIDER.profile)
    throw new Error('Resolve the Provider profile before validating its model.')
  if (
    agent.contextTier != null &&
    (agent.contextTier !== 'long' ||
      (agent.provider &&
        agent.provider.type !== MODEL_PROVIDER.copilot &&
        agent.provider.type !== MODEL_PROVIDER.claudeCode &&
        agent.provider.type !== MODEL_PROVIDER.codex) ||
      !catalogModel(models, agent.model)?.contextWindows)
  )
    throw new Error(
      'Long context is unavailable for this connection and model. Reset the context window to default.',
    )
  if (
    agent.provider?.type === MODEL_PROVIDER.cursor ||
    agent.provider?.type === MODEL_PROVIDER.cursorApi
  ) {
    if (!agent.model?.trim()) throw new Error('Choose a model from the Cursor catalogue.')
    if (agent.reasoningEffort != null) throw new Error(CURSOR_DEFAULT_EFFORT_ERROR)
    return
  }
  if (
    agent.provider?.type === MODEL_PROVIDER.gemini ||
    agent.provider?.type === MODEL_PROVIDER.geminiApi
  ) {
    if (!agent.model?.trim())
      throw new Error('Choose a model from the Google Gemini account catalogue.')
    if (agent.reasoningEffort != null) throw new Error(GEMINI_DEFAULT_EFFORT_ERROR)
    return
  }
  if (agent.provider && agent.provider.type !== MODEL_PROVIDER.copilot) {
    if (!agent.model?.trim()) throw new Error('A custom Provider requires an explicit model ID.')
    if (
      agent.reasoningEffort != null &&
      !reasoningEffortSchema.safeParse(agent.reasoningEffort).success
    )
      throw new Error(`Reasoning effort "${agent.reasoningEffort}" is not supported by this SDK.`)
    return
  }
  const available = models.find((entry) => entry.id === agent.model)
  if (agent.model && !available)
    throw new Error(
      `The configured model "${agent.model}" is not available to this ${runtimeName} account.`,
    )
  if (agent.reasoningEffort != null) {
    if (!reasoningEffortSchema.safeParse(agent.reasoningEffort).success)
      throw new Error(
        `Reasoning effort "${agent.reasoningEffort}" is not supported as a ${runtimeName} session override.`,
      )
    if (!agent.model) throw new Error('Explicit reasoning effort requires a known effective model.')
    if (
      !available?.supportsReasoningEffort ||
      !available.supportedReasoningEfforts?.includes(agent.reasoningEffort)
    )
      throw new Error(
        `The model "${agent.model}" does not support reasoning effort "${agent.reasoningEffort}".`,
      )
  }
}
