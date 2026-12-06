import { createHash, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  MODEL_PROVIDER,
  modelProviderSchema,
  providerEnvironmentNameSchema,
  sameProvider,
  type DirectModelProvider,
  type ModelProvider,
} from '../../shared/model-provider'
import {
  providerProfileInputSchema,
  providerSecretValueSchema,
  type ProviderProfile,
  type ProviderProfileInput,
} from '../../shared/provider-profiles'
import type { ProviderSettings } from '../../shared/settings'
import { credentialCipher, type CredentialCipher } from '../storage/credential-cipher'
import {
  atomicWrite,
  commitWithRollback,
  OperationQueue,
  readBoundedUtf8,
} from '../storage/file-operations'
import { SettingsStore } from '../storage/settings-store'
import { inferProviderAuthentication, validateProviderEnvironment } from './environment'

export type ProviderCipher = CredentialCipher
export type ResolvedProvider = {
  provider: DirectModelProvider
  id?: string
  environment?: Record<string, string>
  apiKey?: string
}

const bindingHashSchema = z.string().regex(/^[a-f0-9]{64}$/)
const storedCredentials = z.record(
  z.string(),
  z
    .object({
      binding: bindingHashSchema,
      values: z.record(
        providerEnvironmentNameSchema,
        z
          .string()
          .min(4)
          .max(128_000)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      ),
    })
    .strict(),
)
const secretEnvelopeSchema = z
  .object({
    v: z.literal(1),
    id: z.string(),
    name: z.string(),
    binding: bindingHashSchema,
    value: providerSecretValueSchema,
  })
  .strict()
type Credentials = z.infer<typeof storedCredentials>
type SecretEnvelope = z.infer<typeof secretEnvelopeSchema>
const MAX_BYTES = 16 * 1024 * 1024
const queues = new OperationQueue()

function binding(profile: ProviderSettings): string {
  return createHash('sha256')
    .update(JSON.stringify([profile.id, profile.provider]))
    .digest('hex')
}

function dto(profile: ProviderSettings, credentials: Credentials): ProviderProfile {
  const saved = Object.hasOwn(credentials, profile.id) ? credentials[profile.id] : undefined
  if (saved && saved.binding !== binding(profile))
    throw new Error('The saved environment does not match this Provider connection.')
  return { ...profile, environmentNames: Object.keys(saved?.values ?? {}).sort() }
}

export class ProviderStore {
  private readonly filename: string
  readonly settingsStore: SettingsStore

  constructor(
    directory: string,
    private readonly cipher?: ProviderCipher,
    settingsStore?: SettingsStore,
  ) {
    this.filename = join(resolve(directory), 'provider-environments.json')
    this.settingsStore = settingsStore ?? new SettingsStore(resolve(directory))
  }

  private async readCredentials(): Promise<Credentials> {
    try {
      const content = await readBoundedUtf8(this.filename, MAX_BYTES, {
        maxBytesMessage: 'Provider credentials exceed the storage limit.',
        changedMessage: 'Provider credentials changed while reading.',
      })
      if (content === null) return {}
      return storedCredentials.parse(JSON.parse(content))
    } catch {
      throw new Error('Unable to read encrypted Provider environments.')
    }
  }

  private async writeCredentials(credentials: Credentials): Promise<void> {
    const text = JSON.stringify(storedCredentials.parse(credentials))
    if (Buffer.byteLength(text) > MAX_BYTES)
      throw new Error('Provider credentials exceed the storage limit.')
    await atomicWrite(this.filename, text)
  }

  private async write(
    profiles: ProviderSettings[],
    credentials: Credentials,
    previous: Credentials,
  ) {
    await commitWithRollback(
      () => this.writeCredentials(credentials),
      () => this.settingsStore.updateGlobal((settings) => ({ ...settings, providers: profiles })),
      () => this.writeCredentials(previous),
      () => new Error('Provider save and credential rollback failed. Verify the saved connection.'),
    )
  }

  private async decrypt(
    values: Record<string, string>,
    profileId: string,
    expectedBinding: string,
  ): Promise<Record<string, string>> {
    const entries = Object.entries(values)
    if (!entries.length) return {}
    const cipher = await credentialCipher(this.cipher, 'Provider environment')
    const decrypted: [string, string][] = []
    for (const [name, ciphertext] of entries) {
      let envelope: SecretEnvelope
      try {
        envelope = secretEnvelopeSchema.parse(
          JSON.parse(cipher.decryptString(Buffer.from(ciphertext, 'base64'))),
        )
      } catch {
        throw new Error('Unable to decrypt this Provider environment. Re-enter its values.')
      }
      if (
        envelope.id !== profileId ||
        envelope.name !== name ||
        envelope.binding !== expectedBinding
      )
        throw new Error('Saved secrets do not match this Provider connection.')
      decrypted.push([name, envelope.value])
    }
    return Object.fromEntries(decrypted)
  }

  async list(): Promise<ProviderProfile[]> {
    return queues.run(this.filename, async () => {
      const [{ providers }, credentials] = await Promise.all([
        this.settingsStore.global(),
        this.readCredentials(),
      ])
      return providers.map((profile) => dto(profile, credentials))
    })
  }

  async save(input: ProviderProfileInput): Promise<ProviderProfile> {
    const parsed = providerProfileInputSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Provider connection or environment variables.')
    const {
      id: requestedId,
      name,
      provider,
      environment,
    } = inferProviderAuthentication(parsed.data)
    const id = requestedId ?? randomUUID()
    return queues.run(this.filename, async () => {
      const { providers } = await this.settingsStore.global()
      const previous = providers.find((profile) => profile.id === id)
      if (requestedId && !previous) throw new Error('This Provider no longer exists.')
      if (previous && !sameProvider(previous.provider, provider))
        throw new Error('Create a new Provider to change its endpoint, protocol or authentication.')
      const profile = { id, name, provider: previous?.provider ?? provider }
      const credentials = await this.readCredentials()
      const saved = Object.hasOwn(credentials, id) ? credentials[id] : undefined
      const expectedBinding = binding(profile)
      if (saved && saved.binding !== expectedBinding)
        throw new Error('Saved secrets do not match this Provider connection.')
      const encrypted = new Map(Object.entries(saved?.values ?? {}))
      if (!previous || environment.length) {
        const updatedKeys = new Set(environment.map(({ name: key }) => key.toUpperCase()))
        const retainedEntries: [string, string][] = []
        for (const [savedKey, savedCiphertext] of Object.entries(saved?.values ?? {})) {
          if (updatedKeys.has(savedKey.toUpperCase())) encrypted.delete(savedKey)
          else retainedEntries.push([savedKey, savedCiphertext])
        }
        const values = new Map(
          Object.entries(
            await this.decrypt(Object.fromEntries(retainedEntries), profile.id, expectedBinding),
          ),
        )
        for (const { name: key, value } of environment) {
          if (value !== null) values.set(key, value)
        }
        validateProviderEnvironment(profile.provider, Object.fromEntries(values), !previous)
        const replacements = environment.filter(
          (entry): entry is { name: string; value: string } => entry.value !== null,
        )
        if (replacements.length) {
          const cipher = await credentialCipher(this.cipher, 'Provider environment')
          try {
            for (const { name: key, value } of replacements) {
              const envelope: SecretEnvelope = {
                v: 1,
                id: profile.id,
                name: key,
                binding: expectedBinding,
                value,
              }
              const ciphertext = cipher.encryptString(JSON.stringify(envelope))
              if (!ciphertext.length) throw new Error()
              encrypted.set(key, ciphertext.toString('base64'))
            }
          } catch {
            throw new Error('Unable to encrypt this Provider environment.')
          }
        }
      }
      const next = { ...credentials }
      if (encrypted.size)
        next[id] = { binding: expectedBinding, values: Object.fromEntries(encrypted) }
      else delete next[id]
      const profiles = previous
        ? providers.map((item) => (item.id === id ? profile : item))
        : [...providers, profile]
      await this.write(profiles, next, credentials)
      return dto(profile, next)
    })
  }

  remove(id: string): Promise<void> {
    return queues.run(this.filename, async () => {
      const { providers } = await this.settingsStore.global()
      if (!providers.some((profile) => profile.id === id)) return
      const previous = await this.readCredentials()
      const next = { ...previous }
      delete next[id]
      await this.write(
        providers.filter((item) => item.id !== id),
        next,
        previous,
      )
    })
  }

  async resolve(reference: ModelProvider): Promise<ResolvedProvider> {
    const parsed = modelProviderSchema.parse(reference)
    if (parsed.type !== MODEL_PROVIDER.profile) return { provider: parsed }
    return queues.run(this.filename, async () => {
      const { providers } = await this.settingsStore.global()
      const profile = providers.find((item) => item.id === parsed.id)
      if (!profile)
        throw new Error('Provider connection no longer exists. Choose another Provider.')
      const credentials = await this.readCredentials()
      const saved = Object.hasOwn(credentials, profile.id) ? credentials[profile.id] : undefined
      const expectedBinding = binding(profile)
      if (saved && saved.binding !== expectedBinding)
        throw new Error('Saved secrets do not match this Provider connection.')
      const environment = await this.decrypt(saved?.values ?? {}, profile.id, expectedBinding)
      const apiKey = validateProviderEnvironment(profile.provider, environment)
      return { id: profile.id, provider: profile.provider, environment, apiKey }
    })
  }
}
