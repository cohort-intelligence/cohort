import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ModelAccountStatus, ModelLoginHint } from '../../../../shared/model-connections'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import { credentialCipher, type CredentialCipher } from '../../../storage/credential-cipher'
import { atomicWrite, readBoundedUtf8 } from '../../../storage/file-operations'
import { InterruptedRun } from '../../runtime/errors'
import { cursorRequest } from './client'
import { cursorKey } from './protocol'

const disconnected: ModelAccountStatus = {
  status: 'disconnected',
  authenticated: false,
  models: [],
  error: null,
}
const identity = {
  v: 1,
  id: 'cursor',
  name: 'CURSOR_API_KEY',
  binding: createHash('sha256').update('cohort:cursor:built-in').digest('hex'),
} as const
const envelope = z
  .object({
    v: z.literal(identity.v),
    id: z.literal(identity.id),
    name: z.literal(identity.name),
    binding: z.literal(identity.binding),
    value: cursorKey,
  })
  .strict()

export class CursorAccount extends ModelProviderAdapter {
  private readonly path: string
  constructor(
    private readonly directory: string,
    private readonly cipher?: CredentialCipher,
    private readonly execute = cursorRequest,
  ) {
    super()
    this.path = join(directory, 'account.enc')
  }

  async key() {
    const ciphertext = await readBoundedUtf8(this.path, 128000)
    if (ciphertext === null) return undefined
    const cipher = await credentialCipher(this.cipher, 'Cursor')
    try {
      return envelope.parse(JSON.parse(cipher.decryptString(Buffer.from(ciphertext, 'base64'))))
        .value
    } catch {
      throw new Error('Unable to decrypt the Cursor sign-in. Sign in again.')
    }
  }

  protected async readConnection(signal: AbortSignal) {
    const key = await this.key()
    return key ? this.catalogue(key, signal) : disconnected
  }

  inspect(apiKey: string, signal: AbortSignal, environment?: Record<string, string>) {
    return this.catalogue(apiKey, signal, { ...environment, CURSOR_API_KEY: apiKey })
  }

  private async catalogue(
    apiKey: string,
    signal: AbortSignal,
    environment?: Record<string, string>,
  ): Promise<ModelAccountStatus> {
    if (!cursorKey.safeParse(apiKey).success)
      throw new Error('Set a valid CURSOR_API_KEY for this connection.')
    const response = await this.execute(
      this.directory,
      { type: 'catalogue', apiKey: environment ? undefined : apiKey },
      { signal, environment },
    )
    if (response.type !== 'catalogue') throw new Error('Cursor did not return a model catalogue.')
    const models = await this.catalog(signal, async () => {
      if (response.unavailable)
        throw new Error('Unable to list Cursor models. Retry the catalogue request.')
      return response.models.filter(
        (model) => !model.id.includes(apiKey) && !model.name.includes(apiKey),
      )
    })
    return { status: 'ready', authenticated: true, error: null, ...models }
  }

  async login(
    signal: AbortSignal,
    hint: (value: ModelLoginHint) => void,
    openUrl: (url: string) => Promise<void>,
  ) {
    const cipher = await credentialCipher(this.cipher, 'Cursor')
    const response = await this.execute(
      this.directory,
      { type: 'login' },
      {
        signal,
        openUrl: async (url) => {
          hint({ url })
          await openUrl(url)
        },
      },
    )
    if (response.type !== 'login') throw new Error('Cursor sign-in did not finish.')
    const status = await this.catalogue(response.apiKey, signal)
    if (signal.aborted) throw new InterruptedRun()
    const previous = await readBoundedUtf8(this.path, 128000)
    if (signal.aborted) throw new InterruptedRun()
    const value = cipher.encryptString(JSON.stringify({ ...identity, value: response.apiKey }))
    await atomicWrite(this.path, value.toString('base64'))
    if (signal.aborted) {
      if (previous === null) await rm(this.path, { force: true })
      else await atomicWrite(this.path, previous)
      throw new InterruptedRun()
    }
    return status
  }

  async logout(signal: AbortSignal) {
    if (signal.aborted) throw new InterruptedRun()
    await rm(this.path, { force: true })
    return disconnected
  }
}
