import { errorMessage } from '../../shared/contracts'
import { agentModelSchema, connectionSchema } from '../../shared/contracts/runtime'
import type { ModelAccountStatus, ModelLoginHint } from '../../shared/model-connections'
import { InterruptedRun } from '../agents/runtime/errors'

export type ProviderModel = ModelAccountStatus['models'][number]

export function sanitizeProviderError(
  error: unknown,
  options: { urlPlaceholder?: string; bearerReplacement?: string } = {},
): string {
  const { urlPlaceholder = '[provider URL]', bearerReplacement = '[redacted]' } = options
  return errorMessage(error)
    .slice(0, 2048)
    .replace(
      /"((?:access|refresh|id)_token|apiKey|token|secret)"\s*:\s*"[^"]*(?:"|$)/gi,
      '"$1":"[redacted]"',
    )
    .replace(/\b[\w.%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, '[account]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, urlPlaceholder)
    .replace(/\bBearer\s+\S+/gi, bearerReplacement)
    .replace(
      /\b((?:access|refresh|id)_token|api[_-]?key)\s*[:=]\s*["']?[^"'\s,}]+/gi,
      '$1=[redacted]',
    )
}

export function modelProviderError(error: unknown): string {
  return sanitizeProviderError(error)
}

export abstract class ModelProviderAdapter {
  protected abstract readConnection(signal: AbortSignal): Promise<ModelAccountStatus>

  async check(signal: AbortSignal): Promise<ModelAccountStatus> {
    if (signal.aborted) throw new InterruptedRun()
    return connectionSchema.parse(await this.readConnection(signal))
  }

  async listModels(signal: AbortSignal): Promise<ProviderModel[]> {
    const connection = await this.check(signal)
    if (!connection.authenticated)
      throw new Error(connection.error ?? 'Connect this Provider before loading models.')
    if (connection.modelsError) throw new Error(connection.modelsError)
    return connection.models
  }

  async login(
    _signal: AbortSignal,
    _hint: (value: ModelLoginHint) => void,
    _openUrl: (url: string) => Promise<void>,
  ): Promise<ModelAccountStatus> {
    throw new Error('This Provider uses endpoint credentials, not native account sign-in.')
  }

  async logout(_signal: AbortSignal): Promise<ModelAccountStatus> {
    throw new Error('This Provider uses endpoint credentials, not native account sign-out.')
  }

  protected async catalog(
    signal: AbortSignal,
    load: () => Promise<unknown>,
  ): Promise<Pick<ModelAccountStatus, 'models' | 'modelsError'>> {
    try {
      const models = agentModelSchema
        .array()
        .max(1000)
        .parse(await load())
      if (signal.aborted) throw new InterruptedRun()
      if (!models.length) throw new Error('This Provider returned no available models.')
      if (new Set(models.map((model) => model.id)).size !== models.length)
        throw new Error('This Provider returned duplicate model IDs.')
      return { models, modelsError: null }
    } catch (error) {
      if (signal.aborted || error instanceof InterruptedRun) throw new InterruptedRun()
      return { models: [], modelsError: modelProviderError(error) }
    }
  }
}
