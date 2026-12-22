import { randomUUID } from 'node:crypto'
import { errorMessage } from '../../../../shared/contracts'
import {
  providerRedactionSecrets,
  withRedactionSecrets,
  redactToolText,
} from '../../../tools/redaction'
import { untilAborted } from '../../runtime/cancellation'
import { CredentialEvents } from '../../runtime/credential-events'
import { InterruptedRun } from '../../runtime/errors'
import { validateAgentModel } from '../../runtime/model-configuration'
import type {
  AgentRequest,
  AgentRunOptions,
  AgentRuntime,
  AgentConnection,
} from '../../runtime/interfaces/runtime'
import type { AgentResult } from '../../runtime/interfaces/events'
import { AgentResultCollector } from '../../runtime/result'
import {
  ActiveRunTracker,
  formatReplayPrompt,
  MAX_REPLAY_CHARACTERS,
} from '../../runtime/run-tracker'
import { CursorAccount } from './account'
import { cursorRequest } from './client'
import { cursorTools } from './tools'

export class CursorAdapter implements AgentRuntime {
  readonly kind = 'cursor'
  private readonly runs = new ActiveRunTracker<{
    controller: AbortController
    done: Promise<void>
  }>('Cursor is shutting down.')
  constructor(
    private readonly directory: string,
    private readonly execute = cursorRequest,
    private readonly account = new CursorAccount(directory),
  ) {}

  async connect(): Promise<AgentConnection> {
    return { status: 'ready', authenticated: false, error: null, models: [] }
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    const { provider, model, environment } = request.agent
    const custom = provider?.type === 'cursor-api'
    if (
      !custom &&
      (provider?.type !== 'cursor' ||
        request.agent.apiKey !== undefined ||
        environment !== undefined)
    )
      throw new Error('Choose a Cursor account or a Cursor API key connection.')
    validateAgentModel(request.agent, [])
    if (!model) throw new Error('Choose a model from the Cursor catalogue.')
    if (request.attachments?.length || request.historyAttachments?.length)
      throw new Error('Cursor preview does not support image attachments.')
    if (request.history.length > MAX_REPLAY_CHARACTERS)
      throw new Error('This discussion exceeds the replay limit. Start a new discussion.')
    const controller = new AbortController()
    const timeout = AbortSignal.timeout(10 * 60_000)
    const signal = AbortSignal.any([
      controller.signal,
      timeout,
      ...(options.signal ? [options.signal] : []),
    ])
    let finish!: () => void
    this.runs.register(request.key, request.agent.concurrencyKey, {
      controller,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
    })
    let bridge: ReturnType<typeof cursorTools> | undefined
    const tools = new AbortController()
    const toolSignal = AbortSignal.any([signal, tools.signal])
    const release = () => options.releaseApprovals?.()
    toolSignal.addEventListener('abort', release, { once: true })
    try {
      const apiKey = custom
        ? request.agent.apiKey
        : await untilAborted(() => this.account.key(), signal)
      if (!apiKey)
        throw new Error(
          custom
            ? 'Set CURSOR_API_KEY for this connection.'
            : 'Sign in to Cursor in Settings → Global → Providers.',
        )
      const secrets = providerRedactionSecrets(apiKey, environment)
      return await withRedactionSecrets(secrets, async () => {
        const collector = new AgentResultCollector()
        const events = new CredentialEvents(custom ? [] : secrets, (event) => {
          if (signal.aborted) return
          collector.event(event)
          options.onEvent?.(event)
        })
        const id = randomUUID()
        let text = ''
        let reasoning = ''
        try {
          bridge = cursorTools(request, options, toolSignal)
          await untilAborted(() => options.validateContext?.(), signal)
          const response = await this.execute(
            this.directory,
            {
              type: 'run',
              apiKey: custom ? undefined : apiKey,
              discoverProjectInstructions: request.discoverProjectInstructions,
              model,
              tools: bridge.tools,
              prompt: `Agent instructions:\n${request.systemPrompt}\n\n${formatReplayPrompt(request.history, `Message from cohort:\n${request.prompt}`)}`,
            },
            {
              signal,
              project: request.discoverProjectInstructions ? request.directory : undefined,
              environment: custom ? { ...environment, CURSOR_API_KEY: apiKey } : undefined,
              call: bridge.call,
              closeTools: () => tools.abort(),
              delta: (content, thinking) => {
                if (thinking) reasoning += content
                else text += content
                events.append({ type: thinking ? 'reasoning_delta' : 'delta', id, content })
              },
            },
          )
          await untilAborted(() => options.validateContext?.(), signal)
          if (response.type !== 'done') throw new Error('Cursor did not complete the request.')
          const reply = response.result.trim() ? response.result : text
          if (!reply.trim()) throw new Error('Cursor returned no text.')
          if (response.usage) events.append({ type: 'usage', usage: response.usage })
          if (reasoning) events.append({ type: 'reasoning', id, content: reasoning })
          events.append({ type: 'message', id, content: reply })
          return collector.result()
        } catch (error) {
          if (error instanceof InterruptedRun) throw error
          throw new Error(redactToolText(errorMessage(error)))
        } finally {
          for (const event of events.finish()) if (!signal.aborted) options.onEvent?.(event)
        }
      })
    } catch (error) {
      if (controller.signal.aborted || options.signal?.aborted) throw new InterruptedRun()
      if (timeout.aborted) throw new Error('The Cursor response timed out.')
      if (!(error instanceof InterruptedRun))
        options.onEvent?.({ type: 'error', message: errorMessage(error) })
      throw error
    } finally {
      try {
        controller.abort()
        await bridge?.drain()
      } finally {
        toolSignal.removeEventListener('abort', release)
        this.runs.release(request.key)
        finish()
      }
    }
  }

  async abort(key: string) {
    const run = this.runs.get(key)
    run?.controller.abort()
    await run?.done
  }

  stop() {
    return this.runs.stop((key) => this.abort(key))
  }
}
