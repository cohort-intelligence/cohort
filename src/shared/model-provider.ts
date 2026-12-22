import { z } from 'zod'

export type { ProviderProfile, ProviderProfileInput } from './provider-profiles'

export const MODEL_PROVIDER = {
  copilot: 'copilot',
  codex: 'codex',
  claudeCode: 'claude-code',
  openai: 'openai',
  anthropic: 'anthropic',
  gemini: 'gemini',
  cursor: 'cursor',
  cursorApi: 'cursor-api',
  copilotToken: 'copilot-token',
  geminiApi: 'gemini-api',
  profile: 'profile',
} as const
export const NATIVE_MODEL_PROVIDER = {
  copilot: MODEL_PROVIDER.copilot,
  codex: MODEL_PROVIDER.codex,
  claudeCode: MODEL_PROVIDER.claudeCode,
  gemini: MODEL_PROVIDER.gemini,
  cursor: MODEL_PROVIDER.cursor,
} as const
export const nativeModelProviderKindSchema = z.enum(NATIVE_MODEL_PROVIDER)
export type NativeModelProviderKind = z.infer<typeof nativeModelProviderKindSchema>
export const COPILOT_PROVIDER = { type: MODEL_PROVIDER.copilot } as const
export const OPENAI_ENDPOINT = 'https://api.openai.com/v1'
export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com'
export const ANTHROPIC_AUTH_ENV = {
  'api-key': 'ANTHROPIC_API_KEY',
  bearer: 'ANTHROPIC_AUTH_TOKEN',
} as const
export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com'
export const MODEL_API = {
  anthropic: 'anthropic',
  responses: 'responses',
  completions: 'completions',
} as const
export type ModelApi = (typeof MODEL_API)[keyof typeof MODEL_API]

export const providerModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\u0000-\u0020\u007f]+$/)

const endpointSchema = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.includes('?') &&
      !value.includes('#') &&
      !/[\u0000-\u0020\u007f]/.test(value)
    )
  }, 'Use an HTTP(S) endpoint without credentials, query parameters or a fragment.')
  .url()

export const providerEnvironmentNameSchema = z
  .string()
  .trim()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)

export const providerProfileIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)

export const customModelProviderSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal(MODEL_PROVIDER.openai),
      baseUrl: endpointSchema,
      wireApi: z.enum(['completions', 'responses']).default('completions'),
      apiKeyEnv: providerEnvironmentNameSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal(MODEL_PROVIDER.anthropic),
      baseUrl: endpointSchema,
      // Some compatible services list models only on their OpenAI-compatible
      // path. It receives the same credential, so it must share the origin.
      catalogUrl: endpointSchema.optional(),
      apiKeyEnv: providerEnvironmentNameSchema.optional(),
      authType: z.enum(['api-key', 'bearer']).optional(),
    })
    .strict()
    .refine(
      // Malformed endpoints are already reported by their own field.
      ({ baseUrl, catalogUrl }) =>
        catalogUrl === undefined ||
        !URL.canParse(catalogUrl) ||
        !URL.canParse(baseUrl) ||
        new URL(catalogUrl).origin === new URL(baseUrl).origin,
      { path: ['catalogUrl'], message: 'Use a model catalogue endpoint on the same origin.' },
    ),
  z.object({ type: z.literal(MODEL_PROVIDER.copilotToken) }).strict(),
  z.object({ type: z.literal(MODEL_PROVIDER.cursorApi) }).strict(),
  z
    .object({ type: z.literal(MODEL_PROVIDER.geminiApi), baseUrl: z.literal(GEMINI_ENDPOINT) })
    .strict(),
])

const nativeProviderSchema = z.object({ type: nativeModelProviderKindSchema }).strict()
export const directModelProviderSchema = z.union([nativeProviderSchema, customModelProviderSchema])
export const modelProviderSchema = z.discriminatedUnion('type', [
  nativeProviderSchema,
  z.object({ type: z.literal(MODEL_PROVIDER.profile), id: providerProfileIdSchema }).strict(),
])

export type DirectModelProvider = z.infer<typeof directModelProviderSchema>
export type CustomModelProvider = z.infer<typeof customModelProviderSchema>
export type ModelProvider = z.infer<typeof modelProviderSchema>
export type NativeModelProvider = z.infer<typeof nativeProviderSchema>

export function isNativeAccountProvider(
  provider: ModelProvider | DirectModelProvider,
): provider is NativeModelProvider {
  return nativeModelProviderKindSchema.safeParse(provider.type).success
}

export function providerCredentialName(provider: CustomModelProvider): string | undefined {
  switch (provider.type) {
    case MODEL_PROVIDER.cursorApi:
      return 'CURSOR_API_KEY'
    case MODEL_PROVIDER.copilotToken:
      return 'COPILOT_GITHUB_TOKEN'
    case MODEL_PROVIDER.geminiApi:
      return 'GEMINI_API_KEY'
    case MODEL_PROVIDER.anthropic:
      return provider.apiKeyEnv ?? ANTHROPIC_AUTH_ENV[provider.authType ?? 'api-key']
    case MODEL_PROVIDER.openai:
      return provider.apiKeyEnv
  }
}

export function sameProvider(
  left: ModelProvider | DirectModelProvider,
  right: ModelProvider | DirectModelProvider,
): boolean {
  if (left.type !== right.type) return false
  if (isNativeAccountProvider(left)) return true
  if (left.type === MODEL_PROVIDER.profile && right.type === MODEL_PROVIDER.profile)
    return left.id === right.id
  if (left.type === MODEL_PROVIDER.copilotToken || left.type === MODEL_PROVIDER.cursorApi)
    return true
  if (left.type === MODEL_PROVIDER.geminiApi && right.type === MODEL_PROVIDER.geminiApi)
    return left.baseUrl === right.baseUrl
  if (left.type === MODEL_PROVIDER.anthropic && right.type === MODEL_PROVIDER.anthropic)
    return (
      left.baseUrl === right.baseUrl &&
      left.catalogUrl === right.catalogUrl &&
      left.apiKeyEnv === right.apiKeyEnv &&
      (left.authType ?? 'api-key') === (right.authType ?? 'api-key')
    )
  if (left.type !== MODEL_PROVIDER.openai || right.type !== MODEL_PROVIDER.openai) return false
  return (
    left.baseUrl === right.baseUrl &&
    left.wireApi === right.wireApi &&
    left.apiKeyEnv === right.apiKeyEnv
  )
}
