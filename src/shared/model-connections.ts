import { z } from 'zod'
import { connectionSchema } from './contracts/runtime'
import {
  MODEL_PROVIDER,
  NATIVE_MODEL_PROVIDER,
  directModelProviderSchema,
  isNativeAccountProvider,
  nativeModelProviderKindSchema,
  type ModelProvider,
  type ProviderProfile,
  type NativeModelProviderKind,
} from './model-provider'
import { providerLabel } from './provider-runtime'
import { CONNECTION_STATUS } from './runtime-values'

export const modelLoginHintSchema = z
  .object({
    url: z.string().url().max(4096).optional(),
    userCode: z.string().min(1).max(128).optional(),
  })
  .strict()
export type ModelLoginHint = z.infer<typeof modelLoginHintSchema>

export const modelConnectionSchema = connectionSchema.extend({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  provider: z.enum({
    ...NATIVE_MODEL_PROVIDER,
    copilotToken: MODEL_PROVIDER.copilotToken,
    geminiApi: MODEL_PROVIDER.geminiApi,
    cursorApi: MODEL_PROVIDER.cursorApi,
    openai: MODEL_PROVIDER.openai,
    anthropic: MODEL_PROVIDER.anthropic,
  }),
  profileId: z.string().min(1).max(128).optional(),
  definition: directModelProviderSchema.optional(),
  signingIn: z.boolean(),
  login: modelLoginHintSchema.nullable(),
})
export type ModelConnection = z.infer<typeof modelConnectionSchema>
export type ModelAccountStatus = z.infer<typeof connectionSchema>

export function initialModelConnections(): ModelConnection[] {
  return Object.values(NATIVE_MODEL_PROVIDER).map((provider) => ({
    id: provider,
    name: providerLabel({ type: provider }),
    provider,
    status: CONNECTION_STATUS.disconnected,
    authenticated: false,
    models: [],
    error: null,
    signingIn: false,
    login: null,
  }))
}

export function isModelConnected(connection: ModelConnection | ModelAccountStatus): boolean {
  return connection.status === CONNECTION_STATUS.ready && connection.authenticated
}

export function modelConnectionsFor(
  copilot: ModelAccountStatus,
  connections?: ModelConnection[],
): ModelConnection[] {
  const accounts = initialModelConnections().map((entry) =>
    connections
      ? (connections.find((connection) => connection.id === entry.id) ?? entry)
      : entry.provider === MODEL_PROVIDER.copilot
        ? { ...entry, ...copilot }
        : entry,
  )
  return [
    ...accounts,
    ...(connections?.filter(
      (entry) => !nativeModelProviderKindSchema.safeParse(entry.provider).success,
    ) ?? []),
  ]
}

export function providerModelConnection(
  provider: ModelProvider,
  profiles: readonly ProviderProfile[],
  connections: readonly ModelConnection[],
): ModelConnection | undefined {
  const profile =
    provider.type === MODEL_PROVIDER.profile
      ? profiles.find((entry) => entry.id === provider.id)
      : undefined
  const definition = provider.type === MODEL_PROVIDER.profile ? profile?.provider : provider
  if (!definition) return undefined
  if (isNativeAccountProvider(definition))
    return connections.find((entry) => entry.id === definition.type)
  return provider.type === MODEL_PROVIDER.profile
    ? connections.find((entry) => entry.profileId === provider.id)
    : undefined
}

export function catalogModel(models: ModelAccountStatus['models'], id: string | null | undefined) {
  if (!id) return undefined
  return (
    models.find((model) => model.id === id) ??
    models.find(
      (model) => model.aliases?.includes(id) || model.contextWindows?.longAliases?.includes(id),
    )
  )
}

export function nativeModelConnection(
  connections: ModelConnection[],
  provider: NativeModelProviderKind,
): ModelConnection {
  const connection = connections.find((entry) => entry.id === provider)
  if (!connection) throw new Error(`Missing native model connection: ${provider}.`)
  return connection
}
