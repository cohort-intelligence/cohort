import { mkdir } from 'node:fs/promises'
import { CopilotClient, type CopilotClientOptions } from '@github/copilot-sdk'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import type { ModelAccountStatus, ModelLoginHint } from '../../../../shared/model-connections'
import { runtimeEnvironment } from '../../runtime/environment'
import { untilAborted } from '../../runtime/cancellation'
import { copilotModels } from './models'
import { closeCopilotClient, copilotClientOptions } from './client'
import { InterruptedRun } from '../../runtime/errors'

export class CopilotAccount extends ModelProviderAdapter {
  constructor(
    private readonly directory: string,
    private readonly environment = runtimeEnvironment,
    private readonly createClient: (options: CopilotClientOptions) => CopilotClient = (options) =>
      new CopilotClient(options),
  ) {
    super()
  }

  private async useClient<T>(
    signal: AbortSignal,
    work: (client: CopilotClient) => Promise<T>,
  ): Promise<T> {
    await mkdir(this.directory, { recursive: true })
    if (signal.aborted) throw new InterruptedRun()
    const client = this.createClient(copilotClientOptions(this.directory, true, this.environment()))
    const pending = (async () => {
      await client.start()
      return work(client)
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

  private async read(
    client: CopilotClient,
    signal: AbortSignal,
    includeModels = true,
  ): Promise<ModelAccountStatus> {
    const { isAuthenticated } = await client.getAuthStatus()
    return {
      status: isAuthenticated ? 'ready' : 'disconnected',
      authenticated: isAuthenticated,
      ...(isAuthenticated && includeModels
        ? await this.catalog(signal, async () => copilotModels(await client.listModels()))
        : { models: [], modelsError: null }),
      error: null,
    }
  }

  protected readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    return this.useClient(signal, (client) => this.read(client, signal))
  }

  logout(signal: AbortSignal): Promise<ModelAccountStatus> {
    return this.useClient(signal, async (client) => {
      if ((await client.getAuthStatus()).isAuthenticated) {
        const session = await client.createSession({
          availableTools: [],
          skipCustomInstructions: true,
        })
        const result = await session.rpc.accounts.set({ command: { kind: 'logout' } })
        if (!result.ok) throw new Error('GitHub Copilot did not apply the account sign-out.')
      }
      const status = await this.read(client, signal, false)
      if (status.authenticated)
        throw new Error(
          'Copilot is still signed in with another account or environment credential. Check the Copilot CLI account.',
        )
      return status
    })
  }

  login(
    signal: AbortSignal,
    hint: (value: ModelLoginHint) => void,
    openUrl: (url: string) => Promise<void>,
  ): Promise<ModelAccountStatus> {
    return this.useClient(signal, async (client) => {
      const session = await client.createSession({
        availableTools: [],
        skipCustomInstructions: true,
      })
      const flow = await session.rpc.accounts.login.begin({ kind: 'githubDotCom', method: 'web' })
      let step = flow.step
      while (!signal.aborted) {
        let input: string | undefined
        if (step.kind === 'open-url') {
          hint({ url: step.url })
          await openUrl(step.url)
        } else if (step.kind === 'device-code') {
          hint({ url: step.verificationUri, userCode: step.userCode })
          await openUrl(step.verificationUri)
        } else if (step.kind === 'completed') {
          if (step.result.status === 'completed') {
            const status = await this.read(client, signal)
            if (!status.authenticated)
              throw new Error('Copilot sign-in did not produce an authenticated account.')
            return status
          }
          if (
            step.result.status === 'needs-account-selection' &&
            step.result.accounts?.length === 1
          )
            input = step.result.accounts[0]!.selectionId
          else
            throw new Error(
              'Finish Copilot account selection or secure credential storage in the Copilot CLI, then check the connection.',
            )
        } else if (step.kind === 'error')
          throw new Error('GitHub Copilot sign-in failed. Retry in your browser.')
        else if (step.kind === 'input-required')
          throw new Error(
            'This Copilot sign-in requires additional account input. Complete it in the Copilot CLI.',
          )
        step = await session.rpc.accounts.login.advance({
          flowId: flow.flowId,
          ...(input ? { input } : {}),
        })
      }
      throw new InterruptedRun()
    })
  }
}
