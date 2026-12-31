import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { readBoundedUtf8 } from '../../../storage/file-operations'
import { InterruptedRun } from '../../runtime/errors'
import { bundledCodexExecutable } from './client'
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

const rawModel = z.object({
  slug: z.string().min(1),
  context_window: z.number().int().positive(),
  max_context_window: z.number().int().positive(),
})
const catalogueLimit = 8 * 1024 * 1024

// model/list controls availability; only the raw Codex catalogue includes both window sizes.
async function addContextWindows(
  models: ProviderModel[],
  home: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  try {
    const cached = await readBoundedUtf8(join(home, 'models_cache.json'), catalogueLimit)
    const raw =
      cached ??
      (
        await promisify(execFile)(bundledCodexExecutable(), ['debug', 'models', '--bundled'], {
          cwd: home,
          env,
          signal,
          timeout: 5000,
          windowsHide: true,
          maxBuffer: catalogueLimit,
        })
      ).stdout
    const { models: rows } = z
      .object({ models: z.array(z.unknown()).max(1000) })
      .parse(JSON.parse(raw))
    const byId = new Map(models.map((model) => [model.id, model]))
    for (const row of rows) {
      const parsed = rawModel.safeParse(row)
      if (!parsed.success) continue
      const { slug, context_window: defaultTokens, max_context_window: longTokens } = parsed.data
      const model = byId.get(slug)
      if (model && longTokens > defaultTokens) model.contextWindows = { defaultTokens, longTokens }
    }
  } catch {
    if (signal.aborted) throw new InterruptedRun()
    // Missing optional metadata must not prevent using the normal model catalogue.
  }
}

export async function codexModels(
  client: CodexSession,
  account?: { home: string; env: NodeJS.ProcessEnv; signal: AbortSignal },
): Promise<ProviderModel[]> {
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
  if (account) await addContextWindows(models, account.home, account.env, account.signal)
  return models
}
