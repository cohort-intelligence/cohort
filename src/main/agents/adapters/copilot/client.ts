import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { CopilotClient, RuntimeConnection, type CopilotClientOptions } from '@github/copilot-sdk'
import { connectionSchema, errorMessage } from '../../../../shared/contracts'
import { CONNECTION_STATUS } from '../../../../shared/runtime-values'
import { writeDiagnostic } from '../../../diagnostics'
import { runtimeEnvironment } from '../../runtime/environment'
import type { AgentConnection } from '../../runtime/interfaces/runtime'
import { copilotModels } from './models'
import {
  isolatedProviderEnvironment,
  providerProcessEnvironment,
} from '../../../providers/environment'
import { redactToolText } from '../../../tools/redaction'
import { untilAborted } from '../../runtime/cancellation'

export const COPILOT_LOGIN_REQUIRED = 'Sign in with the GitHub Copilot CLI or gh.'

export function copilotClientOptions(
  directory: string,
  useLoggedInUser: boolean,
  inherited: NodeJS.ProcessEnv,
  environment?: Record<string, string>,
  token?: string,
): CopilotClientOptions {
  const env = useLoggedInUser
    ? providerProcessEnvironment(inherited)
    : isolatedProviderEnvironment(inherited, directory, environment)
  env.TEMP = env.TMP = env.TMPDIR = join(directory, 'temp')
  env.COPILOT_DISABLE_LOGIN_SHELL_ENV = '1'
  if (token) env.COPILOT_GITHUB_TOKEN = token
  return {
    mode: 'empty',
    baseDirectory: directory,
    workingDirectory: directory,
    useLoggedInUser,
    env,
    connection: RuntimeConnection.forStdio({
      ...(token ? { args: ['--auth-token-env', 'COPILOT_GITHUB_TOKEN'] } : {}),
    }),
    logLevel: 'error',
  }
}

export async function hasNativeCopilotAuth(client: CopilotClient): Promise<boolean> {
  const { isAuthenticated, authType } = await client.getAuthStatus()
  return isAuthenticated && (authType === 'user' || authType === 'gh-cli')
}

export async function closeCopilotClient(
  client: CopilotClient,
  directory: string,
): Promise<string[]> {
  const failures: string[] = []
  try {
    failures.push(...(await client.stop()).map(errorMessage))
  } catch (error) {
    failures.push(errorMessage(error))
  }
  if (failures.length) {
    try {
      await client.forceStop()
    } catch (error) {
      failures.push(`Forced SDK shutdown failed: ${errorMessage(error)}`)
      return failures
    }
    writeDiagnostic(
      directory,
      'Graceful Copilot shutdown failed; forced cleanup completed.',
      redactToolText(failures.join('\n')),
    )
  }
  return []
}

export class CopilotConnection {
  client: CopilotClient | null = null
  generation = 0
  private connecting: Promise<AgentConnection> | null = null
  private connection: AgentConnection = {
    status: CONNECTION_STATUS.disconnected,
    authenticated: false,
    error: null,
    models: [],
  }

  constructor(
    private readonly directory: string,
    private readonly requireAuthentication = true,
    private readonly environment?: Record<string, string>,
    private readonly token?: string,
  ) {}

  async connect(signal?: AbortSignal): Promise<AgentConnection> {
    if (this.connection.status === CONNECTION_STATUS.ready) return this.connection
    if (this.connecting) return this.connecting
    this.connecting = this.start(signal)
    try {
      return await this.connecting
    } finally {
      this.connecting = null
    }
  }

  private async start(signal?: AbortSignal): Promise<AgentConnection> {
    const native = this.requireAuthentication && !this.token
    const options = copilotClientOptions(
      this.directory,
      native,
      runtimeEnvironment(),
      this.environment,
      this.token,
    )
    await mkdir(options.env!.TMPDIR!, { recursive: true, mode: 0o700 })
    if (this.client) {
      const errors = await this.closeClient(this.client)
      if (errors.length) throw new Error(errors.join('\n'))
    }
    this.client = new CopilotClient(options)
    this.generation++
    try {
      const client = this.client
      const run = <T>(work: () => Promise<T>) => (signal ? untilAborted(work, signal) : work())
      await run(() => client.start())
      const authenticated = this.requireAuthentication
        ? native
          ? await run(() => hasNativeCopilotAuth(client))
          : (await run(() => client.getAuthStatus())).isAuthenticated
        : false
      if (this.requireAuthentication && !authenticated)
        throw new Error(
          this.token
            ? 'The configured GitHub Copilot token was not accepted.'
            : COPILOT_LOGIN_REQUIRED,
        )
      this.connection = connectionSchema.parse({
        status: CONNECTION_STATUS.ready,
        authenticated,
        error: null,
        models: authenticated ? copilotModels(await run(() => client.listModels())) : [],
      })
      return this.connection
    } catch (error) {
      const errors = await this.closeClient(this.client)
      if (!errors.length) this.client = null
      this.reportError(errorMessage(error))
      if (errors.length)
        throw new Error(`${errorMessage(error)}\nShutdown failed: ${errors.join('\n')}`)
      throw error
    }
  }

  private async closeClient(client: CopilotClient): Promise<string[]> {
    return closeCopilotClient(client, this.directory)
  }

  reportError(detail: string): void {
    this.connection = {
      ...this.connection,
      status: CONNECTION_STATUS.error,
      authenticated: false,
      error: detail,
    }
  }

  async stop(): Promise<void> {
    if (this.connecting) await this.connecting.catch(() => undefined)
    const failures = this.client ? await this.closeClient(this.client) : []
    if (failures.length) {
      const detail = failures.join('\n')
      this.reportError(detail)
      throw new Error(detail)
    }
    this.client = null
    this.connection = {
      status: CONNECTION_STATUS.disconnected,
      authenticated: false,
      error: null,
      models: [],
    }
  }
}
