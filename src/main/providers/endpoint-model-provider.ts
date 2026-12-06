import { z } from 'zod'
import { MODEL_PROVIDER, providerModelIdSchema } from '../../shared/model-provider'
import type { ModelAccountStatus } from '../../shared/model-connections'
import { InterruptedRun } from '../agents/runtime/errors'
import { readProviderJson } from './json-response'
import { ModelProviderAdapter, type ProviderModel } from './model-provider'
import type { ResolvedProvider } from './store'

const pageSchema = z.object({
  data: z
    .array(
      z.object({
        id: providerModelIdSchema,
        display_name: z.string().min(1).max(512).optional(),
        name: z.string().min(1).max(512).optional(),
      }),
    )
    .max(1000),
  has_more: z.boolean().optional(),
  last_id: z.string().min(1).optional(),
})
const errorFreeSchema = z.object({ data: z.array(z.unknown()) })

export class EndpointModelProvider extends ModelProviderAdapter {
  constructor(
    private readonly resolved: ResolvedProvider,
    private readonly request: typeof fetch = fetch,
  ) {
    super()
  }

  private async apiModels(signal: AbortSignal, credential?: string): Promise<ProviderModel[]> {
    const provider = this.resolved.provider
    if (provider.type !== MODEL_PROVIDER.openai && provider.type !== MODEL_PROVIDER.anthropic)
      throw new Error('This Provider does not expose an API model catalogue.')
    // A declared catalogue endpoint is the only one read: no probing or
    // falling back between the Anthropic and OpenAI-compatible paths.
    const catalogue = provider.type === MODEL_PROVIDER.anthropic ? provider.catalogUrl : undefined
    // Without one, an Anthropic connection lists models in the Messages API format.
    const messages = provider.type === MODEL_PROVIDER.anthropic && !catalogue ? provider : undefined
    const root = (catalogue ?? provider.baseUrl).replace(/\/$/, '')
    const location = messages && !root.endsWith('/v1') ? `${root}/v1/models` : `${root}/models`
    const models: ProviderModel[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const url = new URL(location)
      if (messages) url.searchParams.set('limit', '100')
      if (cursor) url.searchParams.set('after_id', cursor)
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (messages) {
        headers['anthropic-version'] = '2023-06-01'
        if (credential)
          headers[messages.authType === 'bearer' ? 'Authorization' : 'x-api-key'] =
            messages.authType === 'bearer' ? `Bearer ${credential}` : credential
      } else if (credential) headers.Authorization = `Bearer ${credential}`
      let response: Response
      try {
        response = await this.request(url, { signal, headers, redirect: 'error' })
      } catch (error) {
        if (signal.aborted) throw new InterruptedRun()
        throw new Error('Cannot reach the Provider model catalogue.', { cause: error })
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`The Provider model catalogue returned HTTP ${response.status}.`)
      }
      const body = await readProviderJson(response, 'The Provider')
      // Some services report failures, such as a rejected credential, as
      // HTTP 200 with an error object. Never echo that untrusted body.
      if (!errorFreeSchema.safeParse(body).success)
        throw new Error('The Provider model catalogue returned an error response.')
      const page = pageSchema.parse(body)
      models.push(
        ...page.data.map((model) => ({
          id: model.id,
          name: model.display_name ?? model.name ?? model.id,
        })),
      )
      if (models.length > 1000) throw new Error('The Provider catalogue exceeds 1000 models.')
      cursor = page.has_more ? page.last_id : undefined
      if (page.has_more && !cursor)
        throw new Error('The Provider returned a truncated model catalogue without a cursor.')
      if (cursor) {
        if (cursors.has(cursor)) throw new Error('The Provider repeated a model catalogue cursor.')
        cursors.add(cursor)
        if (cursors.size > 100) throw new Error('The Provider model catalogue has too many pages.')
      }
    } while (cursor)
    return models
  }

  protected async readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    try {
      const catalogue = await this.catalog(bounded, () =>
        this.apiModels(bounded, this.resolved.apiKey),
      )
      return {
        status: catalogue.modelsError ? 'error' : 'ready',
        authenticated: !catalogue.modelsError,
        error: catalogue.modelsError ?? null,
        ...catalogue,
      }
    } catch (error) {
      if (signal.aborted) throw new InterruptedRun()
      if (bounded.aborted) throw new Error('The Provider model catalogue request timed out.')
      throw error
    }
  }
}
