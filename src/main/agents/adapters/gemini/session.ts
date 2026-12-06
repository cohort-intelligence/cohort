import { z } from 'zod'
import { version as clientVersion } from '../../../../../package.json'
import { providerModelIdSchema } from '../../../../shared/model-provider'
import type { AgentModel } from '../../runtime/interfaces/runtime'
import type { GeminiClient } from './client'

export const PERSONAL_GOOGLE_AUTH = 'oauth-personal'
export const GEMINI_API_AUTH = 'gemini-api-key'
const capability = z.object({})
const initializedSchema = z.object({
  protocolVersion: z.literal(1),
  agentInfo: z.object({ name: z.literal('Antigravity ACP Server'), version: z.string().max(80) }),
  agentCapabilities: z.object({
    auth: z.object({ logout: capability }),
    promptCapabilities: z.object({ image: z.boolean().optional() }).optional(),
    mcpCapabilities: z.object({ http: z.boolean().optional() }).optional(),
  }),
  authMethods: z
    .array(z.object({ id: z.string(), type: z.string().optional() }))
    .max(32)
    .optional(),
})

export async function initializeGemini(client: GeminiClient, useApiKey = false) {
  const parsed = initializedSchema.safeParse(
    await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'cohort', title: 'Cohort', version: clientVersion },
    }),
  )
  const version =
    parsed.success && /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(parsed.data.agentInfo.version)
  if (!parsed.success || !version)
    throw new Error('Google Antigravity CLI with ACP 1, Google sign-in and sign-out is required.')
  const major = Number(version[1])
  const minor = Number(version[2])
  const patch = Number(version[3])
  if (major < 1 || (major === 1 && (minor < 5 || (minor === 5 && patch < 14))))
    throw new Error('Update Google Antigravity CLI to 1.5.14 or later.')
  if (useApiKey) {
    if (!parsed.data.authMethods?.some(({ id }) => id === GEMINI_API_AUTH))
      throw new Error(
        'The installed Antigravity CLI does not offer Gemini API Key authentication in ACP.',
      )
    await client.request('authenticate', { methodId: GEMINI_API_AUTH })
  }
  return {
    images: parsed.data.agentCapabilities.promptCapabilities?.image === true,
    httpMcp: parsed.data.agentCapabilities.mcpCapabilities?.http === true,
    canSignIn:
      parsed.data.authMethods?.some(
        ({ id, type }) => id === PERSONAL_GOOGLE_AUTH && (type === undefined || type === 'agent'),
      ) === true,
  }
}

const sessionSchema = z.object({
  sessionId: z.string().min(1).max(512),
  configOptions: z.unknown().optional(),
})
export type GeminiSession = z.infer<typeof sessionSchema>

export interface GeminiMcpServer {
  type: 'http'
  name: string
  url: string
  headers: { name: string; value: string }[]
}

export async function newGeminiSession(
  client: GeminiClient,
  cwd: string,
  server?: GeminiMcpServer,
): Promise<GeminiSession> {
  const parsed = sessionSchema.safeParse(
    await client.request('session/new', { cwd, mcpServers: server ? [server] : [] }),
  )
  if (!parsed.success) throw new Error('Antigravity CLI did not return a valid Gemini session.')
  return parsed.data
}

const modelOption = z.object({
  value: z.string().min(1).max(512),
  name: z.string().trim().min(1).max(512),
})
const configOptions = z
  .array(z.object({ id: z.string().min(1).max(128), category: z.string().optional() }).loose())
  .max(64)
const modelConfig = z.object({
  id: z.string(),
  type: z.literal('select'),
  currentValue: z.string().min(1).max(512),
  options: z
    .array(z.union([modelOption, z.object({ options: z.array(modelOption).max(1000) })]))
    .min(1)
    .max(1000),
})
const ESCAPED_MODEL_PREFIX = 'acp:'

function modelId(value: string): string {
  // ACP values are opaque and may contain spaces; Team model IDs cannot.
  const id = providerModelIdSchema.safeParse(value)
  if (id.success && id.data === value && !value.startsWith(ESCAPED_MODEL_PREFIX)) return value
  const encoded = ESCAPED_MODEL_PREFIX + Buffer.from(value).toString('base64url')
  if (encoded.length > 512) throw new Error('Antigravity CLI returned an oversized model ID.')
  return encoded
}

export function geminiCatalogue(session: Pick<GeminiSession, 'configOptions'>, images: boolean) {
  const configs = configOptions.safeParse(session.configOptions)
  const config = modelConfig.safeParse(
    configs.success
      ? (configs.data.find((option) => option.id === 'model') ??
          configs.data.find((option) => option.category === 'model'))
      : null,
  )
  if (!config.success)
    throw new Error('Antigravity CLI did not return a model catalogue. Update the CLI and retry.')
  const values = config.data.options.flatMap((option) =>
    'options' in option ? option.options : [option],
  )
  if (
    !values.length ||
    values.length > 1000 ||
    new Set(values.map(({ value }) => value)).size !== values.length
  )
    throw new Error('Antigravity CLI returned an invalid model catalogue.')
  return {
    id: config.data.id,
    current: config.data.currentValue,
    choices: values.map(({ value, name }) => ({
      value,
      model: {
        id: modelId(value),
        name,
        isDefault: value === config.data.currentValue,
        supportsVision: images,
      } satisfies AgentModel,
    })),
  }
}
