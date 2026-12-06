import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { query, type Query } from '@anthropic-ai/claude-agent-sdk'
import { ModelProviderAdapter } from '../../../providers/model-provider'
import type { ModelAccountStatus, ModelLoginHint } from '../../../../shared/model-connections'
import { runtimeEnvironment } from '../../runtime/environment'
import { accountCommand } from '../../runtime/account-command'
import { claudeEnvironment } from './provider'
import { claudeModels } from './models'
import { untilAborted } from '../../runtime/cancellation'
import { InterruptedRun } from '../../runtime/errors'

export type ClaudeModelQueryFactory = (
  parameters: Parameters<typeof query>[0],
) => Pick<Query, 'supportedModels' | 'close' | 'return'>

async function* modelOnlyInput(signal: AbortSignal): AsyncGenerator<never, void> {
  if (signal.aborted) return
  // Keep stdin open without sending a user turn or starting inference.
  await new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  )
}

const require = createRequire(import.meta.url)
const statusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string(),
  apiProvider: z.string(),
})

export function bundledClaudeExecutable(): string {
  const musl =
    process.platform === 'linux' &&
    !z
      .object({
        header: z.object({ glibcVersionRuntime: z.string().optional() }),
      })
      .parse(process.report.getReport()).header.glibcVersionRuntime
  const name = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${musl ? '-musl' : ''}`
  const path = join(
    dirname(require.resolve(`${name}/package.json`)),
    process.platform === 'win32' ? 'claude.exe' : 'claude',
  )
  if (!existsSync(path))
    throw new Error('The bundled Claude Code runtime is missing. Reinstall Cohort.')
  return path
}

export class ClaudeAccount extends ModelProviderAdapter {
  constructor(
    private readonly directory: string,
    private readonly environment = runtimeEnvironment,
    private readonly command = accountCommand,
    private readonly executable = bundledClaudeExecutable,
    private readonly createQuery: ClaudeModelQueryFactory = query,
  ) {
    super()
  }

  private async options(signal: AbortSignal) {
    await mkdir(this.directory, { recursive: true })
    return {
      cwd: this.directory,
      env: claudeEnvironment(
        {
          id: 'account',
          concurrencyKey: 'account',
          model: null,
          provider: { type: 'claude-code' },
        },
        this.environment(),
      ),
      signal,
    }
  }

  private async accountStatus(signal: AbortSignal): Promise<ModelAccountStatus> {
    const result = await this.command(
      this.executable(),
      ['--setting-sources', '', 'auth', 'status', '--json'],
      await this.options(signal),
    )
    let value: unknown
    try {
      value = JSON.parse(result.stdout)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new Error('Claude Code returned an invalid account status. Retry the connection.')
    }
    const parsed = statusSchema.safeParse(value)
    if (!parsed.success)
      throw new Error('Claude Code returned an invalid account status. Retry the connection.')
    const status = parsed.data
    if (result.code !== (status.loggedIn ? 0 : 1))
      throw new Error(`Claude Code account check failed (exit code ${result.code}).`)
    if (
      status.loggedIn &&
      (status.apiProvider !== 'firstParty' ||
        !['claude.ai', 'console', 'oauth_token'].includes(status.authMethod))
    )
      throw new Error(
        'Claude Code is using an API or gateway credential. Choose that Provider or sign in to a native Claude account.',
      )
    return {
      status: status.loggedIn ? 'ready' : 'disconnected',
      authenticated: status.loggedIn,
      error: null,
      models: [],
    }
  }

  private async models(signal: AbortSignal) {
    const options = await this.options(signal)
    if (signal.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    let stream: ReturnType<ClaudeModelQueryFactory> | undefined
    let pending: ReturnType<Query['supportedModels']> | undefined
    try {
      stream = this.createQuery({
        prompt: modelOnlyInput(controller.signal),
        options: {
          cwd: options.cwd,
          env: options.env,
          pathToClaudeCodeExecutable: this.executable(),
          abortController: controller,
          tools: [],
          allowedTools: [],
          skills: [],
          plugins: [],
          mcpServers: {},
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          enableFileCheckpointing: false,
        },
      })
      const listing = stream.supportedModels()
      pending = listing
      return claudeModels(await untilAborted(() => listing, signal))
    } finally {
      signal.removeEventListener('abort', cancel)
      controller.abort()
      const [closed] = await Promise.allSettled([
        Promise.resolve().then(async () => {
          if (!stream) return
          stream.close()
          // close() starts cleanup; return() waits for the native process to exit.
          await stream.return(undefined)
        }),
        pending,
      ])
      if (closed.status === 'rejected') throw closed.reason
    }
  }

  protected async readConnection(signal: AbortSignal): Promise<ModelAccountStatus> {
    const account = await this.accountStatus(signal)
    return account.authenticated
      ? { ...account, ...(await this.catalog(signal, () => this.models(signal))) }
      : account
  }

  async logout(signal: AbortSignal): Promise<ModelAccountStatus> {
    const current = await this.accountStatus(signal)
    if (!current.authenticated) return current
    const result = await this.command(
      this.executable(),
      ['--setting-sources', '', 'auth', 'logout'],
      await this.options(signal),
    )
    if (result.code !== 0)
      throw new Error(`Claude Code sign-out failed (exit code ${result.code}).`)
    const status = await this.accountStatus(signal)
    if (status.authenticated)
      throw new Error('Claude Code is still signed in. Check the Claude Code CLI account.')
    return status
  }

  async login(
    signal: AbortSignal,
    hint: (value: ModelLoginHint) => void,
  ): Promise<ModelAccountStatus> {
    let output = ''
    const publishUrl = (line: string): void => {
      const url = line.match(/https:\/\/(?:claude\.ai|console\.anthropic\.com)\/[^\s]+/)?.[0]
      if (url) hint({ url })
    }
    const result = await this.command(
      this.executable(),
      ['--setting-sources', '', 'auth', 'login', '--claudeai'],
      {
        ...(await this.options(signal)),
        output: (value) => {
          output += value
          const lines = output.split(/\r?\n/)
          output = lines.pop() ?? ''
          for (const line of lines) publishUrl(line)
        },
      },
    )
    if (output) publishUrl(output)
    if (result.code !== 0) throw new Error(`Claude Code sign-in failed (exit code ${result.code}).`)
    const status = await this.check(signal)
    if (!status.authenticated)
      throw new Error('Claude Code sign-in did not produce an authenticated account.')
    return status
  }
}
