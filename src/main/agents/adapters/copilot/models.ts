import { z } from 'zod'
import { connectionSchema } from '../../../../shared/contracts'
import type { AgentModel } from '../../runtime/interfaces/runtime'

const sdkModelsSchema = z.array(
  connectionSchema.shape.models.element.omit({ supportsReasoningEffort: true }).extend({
    capabilities: z
      .object({
        supports: z
          .object({ reasoningEffort: z.boolean().optional(), vision: z.boolean().optional() })
          .optional(),
        limits: z
          .object({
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

export function copilotModels(value: unknown): AgentModel[] {
  const discovered = sdkModelsSchema.safeParse(value)
  if (!discovered.success)
    throw new Error(`Invalid Copilot model metadata: ${discovered.error.message}`)
  return discovered.data.map((model) => ({
    id: model.id,
    name: model.name,
    supportsReasoningEffort: model.capabilities?.supports?.reasoningEffort,
    supportsVision: model.capabilities?.supports?.vision,
    imageMediaTypes: model.capabilities?.limits?.vision?.supported_media_types,
    maxImages: model.capabilities?.limits?.vision?.max_prompt_images,
    maxImageBytes: model.capabilities?.limits?.vision?.max_prompt_image_size,
    supportedReasoningEfforts: model.supportedReasoningEfforts,
    defaultReasoningEffort: model.defaultReasoningEffort,
  }))
}
