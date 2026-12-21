import { access, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelAccountStatus } from '../../../../shared/model-connections'
import { hasErrorCode } from '../../../projects/project-files'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import { atomicWrite } from '../../../storage/file-operations'
import { InterruptedRun } from '../../runtime/errors'
import { geminiAuthRequired, geminiExecutable, withGeminiClient } from './client'
import { runtimeEnvironment } from '../../runtime/environment'
import {
  geminiCatalogue,
  initializeGemini,
  newGeminiSession,
  PERSONAL_GOOGLE_AUTH,
} from './session'

const disconnected: ModelAccountStatus = {
  status: 'disconnected',
  authenticated: false,
  error: null,
  models: [],
}

function accountMarker(directory: string): string {
  return join(directory, 'personal-sign-in')
}

export async function hasGeminiAccount(directory: string): Promise<boolean> {
  try {
    await access(accountMarker(directory))
    return true
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false
    throw error
  }
}

export class GeminiAccount extends ModelProviderAdapter {
  constructor(private readonly directory: string) {
    super()
  }

  protected async readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    if (!(await hasGeminiAccount(this.directory))) {
      geminiExecutable(runtimeEnvironment())
      return disconnected
    }
    return this.inspect(signal)
  }

  async login(signal: AbortSignal): Promise<ModelAccountStatus> {
    const status = await this.inspect(signal, true)
    if (!status.authenticated)
      throw new Error('Google sign-in did not complete. Try signing in again.')
    // This records the explicit OAuth choice, not the account identity or credentials.
    const marker = accountMarker(this.directory)
    await atomicWrite(marker, 'oauth-personal\n')
    if (signal.aborted) {
      await rm(marker, { force: true })
      throw new InterruptedRun()
    }
    return status
  }

  async logout(signal: AbortSignal): Promise<ModelAccountStatus> {
    if (!(await hasGeminiAccount(this.directory))) return disconnected
    await withGeminiClient(this.directory, signal, async (client) => {
      await initializeGemini(client)
      await client.request('logout', {})
    })
    const status = await this.inspect(signal)
    if (status.authenticated)
      throw new Error('Google Gemini is still signed in to cohort. Retry sign-out.')
    await rm(accountMarker(this.directory), { force: true })
    return status
  }

  private async inspect(signal: AbortSignal, signIn = false): Promise<ModelAccountStatus> {
    try {
      return await withGeminiClient(this.directory, signal, async (client, cwd) => {
        const { images, canSignIn } = await initializeGemini(client)
        if (signIn) {
          if (!canSignIn) throw new Error('Antigravity CLI did not offer personal Google sign-in.')
          await client.request('authenticate', { methodId: PERSONAL_GOOGLE_AUTH })
        }
        const session = await newGeminiSession(client, cwd)
        return {
          status: 'ready',
          authenticated: true,
          error: null,
          ...(await this.catalog(signal, async () =>
            geminiCatalogue(session, images).choices.map(({ model }) => model),
          )),
        }
      })
    } catch (error) {
      if (!signIn && geminiAuthRequired(error)) return disconnected
      throw error
    }
  }
}
