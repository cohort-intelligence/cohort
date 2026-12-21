import type { CopilotSession } from '@github/copilot-sdk'
import { join, resolve } from 'node:path'
import { errorMessage } from '../../../../shared/contracts'
import { InterruptedRun } from '../../runtime/errors'
import { untilAborted } from '../../runtime/cancellation'
import { requestImages } from '../../runtime/images'
import type { AgentResult } from '../../runtime/interfaces/events'
import type {
  AgentConnection,
  AgentRequest,
  AgentRunOptions,
  AgentRuntime,
} from '../../runtime/interfaces/runtime'
import { validateAgentModel } from '../../runtime/model-configuration'
import { resolveAgentPlugins } from '../../runtime/plugins'
import { AgentResultCollector } from '../../runtime/result'
import {
  ActiveRunTracker,
  emitBlockedPlugins,
  formatReplayPrompt,
  MAX_REPLAY_CHARACTERS,
} from '../../runtime/run-tracker'
import { hasCopilotConnection } from './account'
import { CopilotConnection } from './client'
import { copilotSessionConfig, sessionFingerprint } from './session'
import type { CopilotSessionHolder } from './state'
import { sendCopilotTurn } from './turn'
import { COPILOT_BYOK_ENV, copilotProvider } from './provider'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'

export class CopilotAdapter implements AgentRuntime {
  readonly kind = 'copilot'
  private readonly connection: CopilotConnection
  private generation = 0
  private readonly sessions = new Map<string, CopilotSessionHolder>()
  private readonly runs = new ActiveRunTracker<AbortController>('Copilot is shutting down.')

  constructor(
    private readonly directory: string,
    private readonly accountDirectory = resolve(directory, 'account'),
  ) {
    this.connection = new CopilotConnection(accountDirectory)
  }

  async connect(): Promise<AgentConnection> {
    this.runs.assertIdle()
    if (!(await hasCopilotConnection(this.accountDirectory)))
      throw new Error('Connect GitHub Copilot in Settings > Global > Providers.')
    const connection = await this.connection.connect()
    if (this.generation !== this.connection.generation) {
      for (const [key, holder] of this.sessions) if (!holder.byok) this.sessions.delete(key)
      this.generation = this.connection.generation
    }
    return connection
  }

  async resetAccount(): Promise<void> {
    this.runs.assertIdle()
    if (this.runs.size) throw new Error('Stop active Agent work before signing out.')
    await this.connection.stop()
    for (const [key, holder] of this.sessions) if (!holder.byok) this.sessions.delete(key)
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    if (options.signal?.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    const cancel = () => {
      controller.abort()
      options.releaseApprovals?.()
    }
    this.runs.register(request.key, request.agent.concurrencyKey, controller)
    options.signal?.addEventListener('abort', cancel, { once: true })
    const result = new AgentResultCollector()
    const emit = (event: Parameters<AgentResultCollector['event']>[0]) => {
      result.event(event)
      options.onEvent?.(event)
    }
    let session: CopilotSession | undefined
    let holder: CopilotSessionHolder | undefined
    let customConnection: CopilotConnection | undefined
    let customDirectory: string | undefined
    try {
      const provider = copilotProvider(request.agent.provider, request.agent.apiKey)
      const tokenAuth = request.agent.provider?.type === 'copilot-token'
      if (tokenAuth && !request.agent.apiKey)
        throw new Error('Set COPILOT_GITHUB_TOKEN for this Provider.')
      if (provider || tokenAuth) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        customDirectory = await mkdtemp(join(this.directory, 'connection-'))
        customConnection = new CopilotConnection(
          customDirectory,
          tokenAuth,
          {
            ...request.agent.environment,
            ...(provider && request.agent.apiKey
              ? { [COPILOT_BYOK_ENV]: request.agent.apiKey }
              : {}),
          },
          tokenAuth ? request.agent.apiKey : undefined,
        )
      }
      const connection = customConnection
        ? await customConnection.connect(controller.signal)
        : await this.connect()
      if (controller.signal.aborted) throw new InterruptedRun()
      validateAgentModel(request.agent, connection.models, 'Copilot')
      const plugins = await resolveAgentPlugins(request)
      emitBlockedPlugins(plugins.blocked, result, emit)
      const fingerprint = sessionFingerprint(request, plugins, provider)
      let existing = this.sessions.get(request.key)
      if (existing && existing.fingerprint !== fingerprint) {
        await existing.session!.disconnect()
        this.sessions.delete(request.key)
        existing = undefined
      }
      const attachments = requestImages(request, connection.models, !existing)
      if (!existing && request.history.length > MAX_REPLAY_CHARACTERS)
        throw new Error('This discussion exceeds the demo context limit. Start a new discussion.')
      holder = existing ?? { fingerprint, byok: Boolean(customConnection) }
      holder.run = { request, options, controller, denied: new Set(), emit }
      if (!existing) {
        const client = (customConnection ?? this.connection).client!
        session = await untilAborted(
          () => client.createSession(copilotSessionConfig(holder!, plugins, provider)),
          controller.signal,
        )
        holder.session = session
        this.sessions.set(request.key, holder)
      } else {
        session = existing.session!
      }
      if (controller.signal.aborted) {
        await session.abort()
        throw new InterruptedRun()
      }
      const prompt = formatReplayPrompt(request.history, request.prompt, !existing)
      await sendCopilotTurn(holder, session, holder.run, prompt, attachments)
      return result.result()
    } catch (error) {
      options.releaseApprovals?.()
      if (session) {
        try {
          await session.abort()
        } catch (abortError) {
          controller.abort()
          this.sessions.delete(request.key)
          let detail = `${errorMessage(error)}\nStop failed: ${errorMessage(abortError)}`
          try {
            await session.disconnect()
          } catch (disconnectError) {
            detail += `\nDisconnect failed: ${errorMessage(disconnectError)}`
          }
          throw new Error(detail)
        }
      }
      if (controller.signal.aborted) throw new InterruptedRun()
      throw error
    } finally {
      try {
        if (customConnection) {
          this.sessions.delete(request.key)
          try {
            await customConnection.stop()
          } finally {
            await rm(customDirectory!, { recursive: true, force: true, maxRetries: 2 })
          }
        }
      } finally {
        options.signal?.removeEventListener('abort', cancel)
        if (holder) holder.run = undefined
        options.releaseApprovals?.()
        this.runs.release(request.key)
      }
    }
  }

  async abort(key: string): Promise<void> {
    this.runs.get(key)?.abort()
    const holder = this.sessions.get(key)
    holder?.run?.options.releaseApprovals?.()
    if (holder?.session) await holder.session.abort()
  }

  stop(): Promise<void> {
    return this.runs.stop(
      (key) => this.abort(key),
      async (failures) => {
        try {
          await this.connection.stop()
        } catch (error) {
          failures.push(errorMessage(error))
        }
        if (failures.length) {
          this.connection.reportError(failures.join('\n'))
          return
        }
        this.sessions.clear()
      },
    )
  }
}
