import { z } from 'zod'
import { reasoningEffortSchema } from '../../../../shared/team-model'
import type { ProviderModel } from '../../../providers/model-provider'

const modelsSchema = z
  .array(
    z.object({
      value: z.string().min(1),
      resolvedModel: z.string().min(1).optional(),
      displayName: z.string().min(1),
      supportsEffort: z.boolean().optional(),
      supportedEffortLevels: z.array(reasoningEffortSchema).optional(),
    }),
  )
  .max(1000)

export function claudeModels(value: unknown): ProviderModel[] {
  return modelsSchema.parse(value).map((model) => ({
    id: model.value,
    name: model.displayName,
    ...(model.resolvedModel && model.resolvedModel !== model.value
      ? { aliases: [model.resolvedModel] }
      : {}),
    supportsReasoningEffort: model.supportsEffort,
    supportedReasoningEfforts: model.supportedEffortLevels,
  }))
}
