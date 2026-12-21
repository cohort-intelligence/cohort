import { lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CopilotClient, type CopilotClientOptions } from '@github/copilot-sdk'
import type { ModelAccountStatus } from '../../../../shared/model-connections'
import { hasErrorCode } from '../../../projects/project-files'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import { atomicWrite } from '../../../storage/file-operations'
import { runtimeEnvironment } from '../../runtime/environment'
import { untilAborted } from '../../runtime/cancellation'
import { InterruptedRun } from '../../runtime/errors'
import {
  closeCopilotClient,
  copilotClientOptions,
  COPILOT_LOGIN_REQUIRED,
  hasNativeCopilotAuth,
} from './client'
import { copilotModels } from './models'

const disconnected: ModelAccountStatus = {
  status: 'disconnected',
  authenticated: false,
  error: null,
  models: [],
  modelsError: null,
}

function connectionMarker(directory: string): string {
  return join(directory, 'connected')
}

export async function hasCopilotConnection(directory: string): Promise<boolean> {
  try {
    if (!(await lstat(connectionMarker(directory))).isFile())
      throw new Error('Invalid GitHub Copilot connection state. Try Connect again.')
    return true
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false
    throw error
  }
}

export class CopilotAccount extends ModelProviderAdapter {
  constructor(
    private readonly directory: string,
    private readonly environment = runtimeEnvironment,
    private readonly createClient: (options: CopilotClientOptions) => CopilotClient = (options) =>
      new CopilotClient(options),
  ) {
    super()
  }

  private async inspect(signal: AbortSignal): Promise<ModelAccountStatus> {
    const options = copilotClientOptions(this.directory, true, this.environment())
    await mkdir(options.env!.TMPDIR!, { recursive: true, mode: 0o700 })
    if (signal.aborted) throw new InterruptedRun()
    const client = this.createClient(options)
    const pending = (async (): Promise<ModelAccountStatus> => {
      await client.start()
      if (signal.aborted) throw new InterruptedRun()
      const authenticated = await hasNativeCopilotAuth(client)
      if (signal.aborted) throw new InterruptedRun()
      if (!authenticated) return disconnected
      return {
        status: 'ready',
        authenticated: true,
        error: null,
        ...(await this.catalog(signal, async () => copilotModels(await client.listModels()))),
      }
    })()
    try {
      return await untilAborted(() => pending, signal)
    } finally {
      const closing = signal.aborted
        ? client.forceStop().then(() => [])
        : closeCopilotClient(client, this.directory)
      const [closed] = await Promise.allSettled([closing, pending])
      if (closed.status === 'rejected') throw closed.reason
      if (closed.value.length)
        throw new Error(`Unable to stop the Copilot account client: ${closed.value.join('\n')}`)
    }
  }

  protected async readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    return (await hasCopilotConnection(this.directory)) ? this.inspect(signal) : disconnected
  }

  async login(signal: AbortSignal): Promise<ModelAccountStatus> {
    const status = await this.inspect(signal)
    if (signal.aborted) throw new InterruptedRun()
    if (!status.authenticated) throw new Error(COPILOT_LOGIN_REQUIRED)
    // Record permission to use the CLI login, not the account identity or credentials.
    const marker = connectionMarker(this.directory)
    await atomicWrite(marker, 'connected\n')
    if (signal.aborted) {
      await rm(marker, { force: true })
      throw new InterruptedRun()
    }
    return status
  }

  async logout(signal: AbortSignal): Promise<ModelAccountStatus> {
    if (signal.aborted) throw new InterruptedRun()
    await rm(connectionMarker(this.directory), { force: true })
    return disconnected
  }
}
