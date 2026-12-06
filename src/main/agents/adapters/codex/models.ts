import { z } from 'zod'
import { modelReasoningEffortSchema } from '../../../../shared/team-model'
import type { ProviderModel } from '../../../providers/model-provider'
import type { CodexSession } from './client'

const pageSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().min(1),
        model: z.string().min(1),
        displayName: z.string().min(1),
        hidden: z.boolean(),
        supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string().min(1) })),
        defaultReasoningEffort: z.string().min(1),
        inputModalities: z.array(z.enum(['text', 'image', 'audio'])),
        isDefault: z.boolean(),
      }),
    )
    .max(1000),
  nextCursor: z.string().min(1).nullable(),
})

export async function codexModels(client: CodexSession): Promise<ProviderModel[]> {
  const models: ProviderModel[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const page = pageSchema.parse(
      await client.request('model/list', { cursor, limit: 100, includeHidden: false }),
    )
    for (const model of page.data) {
      if (model.hidden) continue
      const efforts = model.supportedReasoningEfforts.flatMap((effort) => {
        const supported = modelReasoningEffortSchema.safeParse(effort.reasoningEffort)
        return supported.success ? [supported.data] : []
      })
      const defaultEffort = modelReasoningEffortSchema.safeParse(model.defaultReasoningEffort)
      models.push({
        id: model.model,
        name: model.displayName,
        ...(model.id !== model.model ? { aliases: [model.id] } : {}),
        isDefault: model.isDefault,
        supportsReasoningEffort: model.supportedReasoningEfforts.length > 0,
        supportedReasoningEfforts: efforts,
        ...(defaultEffort.success ? { defaultReasoningEffort: defaultEffort.data } : {}),
        supportsVision: model.inputModalities.includes('image'),
      })
    }
    if (models.length > 1000) throw new Error('The Codex model catalogue exceeds 1000 models.')
    cursor = page.nextCursor
    if (cursor) {
      if (cursors.has(cursor)) throw new Error('Codex repeated a model catalogue cursor.')
      cursors.add(cursor)
      if (cursors.size > 100) throw new Error('The Codex model catalogue has too many pages.')
    }
  } while (cursor)
  return models
}
