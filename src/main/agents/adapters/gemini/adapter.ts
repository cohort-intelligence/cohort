import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { errorMessage } from '../../../../shared/contracts'
import { GEMINI_DEFAULT_EFFORT_ERROR } from '../../../../shared/provider-runtime'
import { MODEL_PROVIDER } from '../../../../shared/model-provider'
import { untilAborted } from '../../runtime/cancellation'
import { InterruptedRun } from '../../runtime/errors'
import { requestImages } from '../../runtime/images'
import type { AgentResult } from '../../runtime/interfaces/events'
import type {
  AgentConnection,
  AgentRequest,
  AgentRunOptions,
  AgentRuntime,
} from '../../runtime/interfaces/runtime'
import { AgentResultCollector } from '../../runtime/result'
import {
  ActiveRunTracker,
  formatReplayPrompt,
  MAX_REPLAY_CHARACTERS,
} from '../../runtime/run-tracker'
import { hasGeminiAccount } from './account'
import { withGeminiClient } from './client'
import { geminiCatalogue, initializeGemini, newGeminiSession } from './session'
import { geminiTools, openGeminiToolBridge } from './tools'

const MAX_OUTPUT = 2 * 1024 * 1024
const textUpdate = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.enum(['agent_message_chunk', 'agent_thought_chunk']),
    content: z.object({ type: z.literal('text'), text: z.string() }),
  }),
})
const promptResult = z.object({
  stopReason: z.enum(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']),
})

export class GeminiAdapter implements AgentRuntime {
  readonly kind = 'gemini'
  private readonly runs = new ActiveRunTracker<{
    controller: AbortController
    done: Promise<void>
    release(): void
  }>('Gemini is shutting down.')

  constructor(private readonly directory: string) {}

  async connect(): Promise<AgentConnection> {
    return { status: 'ready', authenticated: false, error: null, models: [] }
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    if (options.signal?.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    let finish!: () => void
    let released = false
    const release = () => {
      if (released) return
      released = true
      options.releaseApprovals?.()
    }
    this.runs.register(request.key, request.agent.concurrencyKey, {
      controller,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      release,
    })
    const timeout = AbortSignal.timeout(5 * 60_000)
    const signal = AbortSignal.any([
      controller.signal,
      timeout,
      ...(options.signal ? [options.signal] : []),
    ])
    const collector = new AgentResultCollector()
    const emit = (event: Parameters<AgentResultCollector['event']>[0]) => {
      if (signal.aborted) return
      collector.event(event)
      options.onEvent?.(event)
    }
    try {
      const { provider, model, apiKey, environment, reasoningEffort } = request.agent
      const api =
        provider?.type === MODEL_PROVIDER.geminiApi && apiKey
          ? { baseUrl: provider.baseUrl, apiKey, environment }
          : undefined
      if (!api && (provider?.type !== MODEL_PROVIDER.gemini || apiKey !== undefined))
        throw new Error('Choose a Google Gemini account or a connection with GEMINI_API_KEY.')
      if (!model) throw new Error('Choose a model from the Google Gemini account catalogue.')
      if (reasoningEffort != null) throw new Error(GEMINI_DEFAULT_EFFORT_ERROR)
      if (!api && !(await hasGeminiAccount(this.directory)))
        throw new Error('Sign in to Google Gemini in Settings → Global → Providers.')
      if (request.history.length > MAX_REPLAY_CHARACTERS)
        throw new Error('This discussion exceeds the demo context limit. Start a new discussion.')
      const tools = geminiTools(request)
      await untilAborted(() => options.validateContext?.(), signal)
      return await withGeminiClient(
        this.directory,
        signal,
        async (client, cwd) => {
          const { images, httpMcp } = await initializeGemini(client, Boolean(api))
          if (tools.length && !httpMcp)
            throw new Error('Update Antigravity CLI to a version supporting HTTP MCP for ACP.')
          const bridge = tools.length
            ? await openGeminiToolBridge(
                tools,
                request.tooling?.sessionId ?? request.key,
                options,
                signal,
                emit,
              )
            : undefined
          try {
            const session = await newGeminiSession(client, cwd, bridge?.endpoint)
            const catalogue = geminiCatalogue(session, images)
            const selected = catalogue.choices.find((choice) => choice.model.id === model)
            if (!selected)
              throw new Error('The selected model is not available to this Google account.')
            if (catalogue.current !== selected.value) {
              const result = await client.request('session/set_config_option', {
                sessionId: session.sessionId,
                configId: catalogue.id,
                value: selected.value,
              })
              const config = z.object({ configOptions: z.unknown() }).safeParse(result)
              if (
                !config.success ||
                geminiCatalogue(config.data, images).current !== selected.value
              )
                throw new Error('Antigravity CLI did not select the requested Gemini model.')
            }
            const attachments = requestImages(
              request,
              catalogue.choices.map((choice) => choice.model),
              true,
            )
            // Prefix user text so a message beginning with "/" is not a CLI slash command.
            const input = [
              `Agent instructions:\n${request.systemPrompt}`,
              bridge?.instructions,
              formatReplayPrompt(request.history, `Message from cohort:\n${request.prompt}`),
            ]
              .filter(Boolean)
              .join('\n\n')
            const id = randomUUID()
            let text = ''
            let reasoning = ''
            client.onUpdate = (value) => {
              const event = textUpdate.safeParse(value)
              if (!event.success || event.data.sessionId !== session.sessionId || signal.aborted)
                return
              const { sessionUpdate, content } = event.data.update
              if (!content.text) return
              if (text.length + reasoning.length + content.text.length > MAX_OUTPUT)
                throw new Error('The Gemini response exceeds the output limit.')
              if (sessionUpdate === 'agent_thought_chunk') {
                reasoning += content.text
                emit({ type: 'reasoning_delta', id, content: content.text })
              } else {
                text += content.text
                emit({ type: 'delta', id, content: content.text })
              }
            }
            await untilAborted(() => options.validateContext?.(), signal)
            bridge?.activate()
            const reply = await client
              .request('session/prompt', {
                sessionId: session.sessionId,
                prompt: [
                  { type: 'text', text: input },
                  ...attachments.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })),
                ],
              })
              .finally(() => bridge?.stop())
            const result = promptResult.safeParse(reply)
            await untilAborted(() => options.validateContext?.(), signal)
            if (!result.success)
              throw new Error('Antigravity CLI did not finish the prompt correctly.')
            if (result.data.stopReason === 'cancelled') throw new InterruptedRun()
            if (result.data.stopReason !== 'end_turn')
              throw new Error(
                result.data.stopReason === 'refusal'
                  ? 'Gemini declined this request.'
                  : 'Gemini stopped before completing its reply. Try a shorter prompt.',
              )
            if (bridge && !bridge.connected())
              throw new Error(
                'Antigravity CLI did not connect to cohort tools. Update the CLI and retry.',
              )
            if (!text.trim()) throw new Error('Gemini ended without a text response.')
            if (reasoning) emit({ type: 'reasoning', id, content: reasoning })
            emit({ type: 'message', id, content: text })
            return collector.result()
          } finally {
            await bridge?.close()
          }
        },
        tools.length > 0,
        api,
        request.discoverProjectInstructions ? request.directory : undefined,
      )
    } catch (error) {
      if (controller.signal.aborted || options.signal?.aborted) throw new InterruptedRun()
      if (timeout.aborted) throw new Error('The Gemini response timed out.')
      if (error instanceof InterruptedRun) throw error
      emit({ type: 'error', message: errorMessage(error) })
      throw error
    } finally {
      try {
        release()
      } finally {
        this.runs.release(request.key)
        finish()
      }
    }
  }

  async abort(key: string): Promise<void> {
    const run = this.runs.get(key)
    if (!run) return
    run.controller.abort()
    try {
      run.release()
    } finally {
      await run.done
    }
  }

  stop(): Promise<void> {
    return this.runs.stop((key) => this.abort(key))
  }
}
