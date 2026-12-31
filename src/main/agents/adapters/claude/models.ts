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
  const rows = modelsSchema.parse(value)
  const ids = new Set(rows.map((model) => model.value))
  const pairs = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
    const base = row.value.replace(/\s*\[1m\]$/i, '')
    if (base !== row.value && ids.has(base)) pairs.set(base, row)
  }
  const variants = new Set(pairs.values())
  return rows
    .filter((model) => !variants.has(model))
    .map((model) => {
      const variant = pairs.get(model.value)
      const resolved = variant?.resolvedModel
      return {
        ...(variant
          ? {
              contextWindows: {
                defaultTokens: 200000,
                longTokens: 1000000,
                longAliases:
                  resolved && resolved !== model.resolvedModel && !ids.has(resolved)
                    ? [variant.value, resolved]
                    : [variant.value],
              },
            }
          : {}),
        id: model.value,
        name: model.displayName,
        ...(model.resolvedModel && model.resolvedModel !== model.value
          ? { aliases: [model.resolvedModel] }
          : {}),
        supportsReasoningEffort: model.supportsEffort,
        supportedReasoningEfforts: model.supportedEffortLevels,
      }
    })
}
