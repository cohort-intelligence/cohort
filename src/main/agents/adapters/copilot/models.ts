import { z } from 'zod'
import { connectionSchema } from '../../../../shared/contracts'
import type { AgentModel } from '../../runtime/interfaces/runtime'

const budget = z.object({ maxPromptTokens: z.number().int().positive().nullish().catch(undefined) })
const sdkModelsSchema = z.array(
  connectionSchema.shape.models.element
    .omit({ supportsReasoningEffort: true, contextWindows: true })
    .extend({
      supportedContextTiers: z.array(z.string()).nullish().catch(undefined),
      billing: z
        .object({ tokenPrices: budget.extend({ longContext: budget.nullish() }).nullish() })
        .nullish()
        .catch(undefined),
      capabilities: z
        .object({
          supports: z
            .object({ reasoningEffort: z.boolean().optional(), vision: z.boolean().optional() })
            .optional(),
          limits: z
            .object({
              max_output_tokens: z.number().int().positive().nullish().catch(undefined),
              max_context_window_tokens: z.number().int().positive().nullish().catch(undefined),
              vision: z
                .object({
                  supported_media_types: z.array(z.string()).optional(),
                  max_prompt_images: z.number().int().nonnegative().optional(),
                  max_prompt_image_size: z.number().int().nonnegative().optional(),
                })
                .optional(),
            })
            .optional(),
        })
        .optional(),
    }),
)

function contextWindows(
  model: z.infer<typeof sdkModelsSchema>[number],
): AgentModel['contextWindows'] {
  const prices = model.billing?.tokenPrices
  if (!prices?.longContext && !model.supportedContextTiers?.includes('long_context'))
    return undefined
  const limits = model.capabilities?.limits
  const output = limits?.max_output_tokens
  const total = (prompt?: number | null) => (prompt && output ? prompt + output : undefined)
  return {
    defaultTokens: total(prices?.maxPromptTokens) ?? limits?.max_context_window_tokens ?? undefined,
    longTokens: total(prices?.longContext?.maxPromptTokens),
  }
}

export function copilotModels(value: unknown): AgentModel[] {
  const discovered = sdkModelsSchema.safeParse(value)
  if (!discovered.success)
    throw new Error(`Invalid Copilot model metadata: ${discovered.error.message}`)
  return discovered.data.map((model) => ({
    id: model.id,
    name: model.name,
    contextWindows: contextWindows(model),
    supportsReasoningEffort: model.capabilities?.supports?.reasoningEffort,
    supportsVision: model.capabilities?.supports?.vision,
    imageMediaTypes: model.capabilities?.limits?.vision?.supported_media_types,
    maxImages: model.capabilities?.limits?.vision?.max_prompt_images,
    maxImageBytes: model.capabilities?.limits?.vision?.max_prompt_image_size,
    supportedReasoningEfforts: model.supportedReasoningEfforts,
    defaultReasoningEffort: model.defaultReasoningEffort,
  }))
}
