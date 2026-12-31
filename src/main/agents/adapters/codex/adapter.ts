import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stringify } from 'smol-toml'
import { z } from 'zod'
import { version as clientVersion } from '../../../../../package.json'
import { errorMessage } from '../../../../shared/contracts'
import { catalogModel } from '../../../../shared/model-connections'
import { untilAborted } from '../../runtime/cancellation'
import { InterruptedRun } from '../../runtime/errors'
import { runtimeEnvironment } from '../../runtime/environment'
import type {
  AgentConnection,
  AgentRequest,
  AgentRunOptions,
  AgentRuntime,
} from '../../runtime/interfaces/runtime'
import type { AgentResult } from '../../runtime/interfaces/events'
import { resolveAgentPlugins } from '../../runtime/plugins'
import { AgentResultCollector } from '../../runtime/result'
import {
  ActiveRunTracker,
  emitBlockedPlugins,
  formatReplayPrompt,
  MAX_REPLAY_CHARACTERS,
} from '../../runtime/run-tracker'
import { requestImages } from '../../runtime/images'
import { stageInstructionWorkspace } from '../instruction-workspace'
import { CodexClient, type CodexClientOptions, type CodexSession } from './client'
import { codexConfiguration, codexConfigOverrides } from './provider'
import { CODEX_HOST_TOOL_PREFIX, codexTools } from './tools'
import { CodexEvents } from './events'
import { nativeCodexThreadConfiguration, readCodexAccount } from './account'
import { codexModels } from './models'

const initializeSchema = z.object({ userAgent: z.string().min(1) })
const threadSchema = z.object({
  thread: z.object({ id: z.string().min(1) }),
  model: z.string(),
  modelProvider: z.string().min(1),
  sandbox: z.object({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
})
const turnStartSchema = z.object({ turn: z.object({ id: z.string().min(1) }) })

export interface CodexAdapterDependencies {
  client?(options: CodexClientOptions): CodexSession
  environment?: () => NodeJS.ProcessEnv
}
interface ActiveRun {
  controller: AbortController
  done: Promise<void>
  release(): void
  close(): Promise<void> | undefined
  releaseError?: unknown
  shutdownError?: Error
}

export class CodexAdapter implements AgentRuntime {
  readonly kind = 'codex'
  private readonly runs = new ActiveRunTracker<ActiveRun>('Codex is shutting down.')

  constructor(
    private readonly directory: string,
    private readonly dependencies: CodexAdapterDependencies = {},
    private readonly accountHome = resolve(directory, 'account'),
  ) {}

  async connect(): Promise<AgentConnection> {
    this.runs.assertIdle()
    return { status: 'ready', authenticated: false, error: null, models: [] }
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    if (options.signal?.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    let finish!: () => void
    let client: CodexSession | undefined
    let closing: Promise<void> | undefined
    let released = false
    const active: ActiveRun = {
      controller,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      release: () => {
        if (released) return
        released = true
        try {
          options.releaseApprovals?.()
        } catch (error) {
          active.releaseError = error
        }
      },
      close: () => {
        if (client) closing ??= Promise.resolve().then(() => client!.close())
        return closing
      },
    }
    this.runs.register(request.key, request.agent.concurrencyKey, active)
    const cancel = () => controller.abort()
    const onAbort = () => {
      active.release()
      void active.close()?.then(
        () => {},
        (error: unknown) => {
          active.shutdownError = new Error(errorMessage(error))
        },
      )
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    options.signal?.addEventListener('abort', cancel, { once: true })
    const collector = new AgentResultCollector()
    const emit = (event: Parameters<AgentResultCollector['event']>[0]) => {
      collector.event(event)
      options.onEvent?.(event)
    }
    let failure: unknown
    let home: string | undefined
    let bridge: ReturnType<typeof codexTools> | undefined
    let responseFailure: unknown
    const responses = new Set<Promise<void>>()
    let rejectToolFailure!: (error: unknown) => void
    const toolFailure = new Promise<never>((_resolve, reject) => {
      rejectToolFailure = reject
    })
    try {
      if (request.history.length > MAX_REPLAY_CHARACTERS)
        throw new Error('This discussion exceeds the demo context limit. Start a new discussion.')
      const images = requestImages(request, [], true)
      const plugins = await untilAborted(() => resolveAgentPlugins(request), controller.signal)
      emitBlockedPlugins(plugins.blocked, collector, emit)
      if (plugins.skillDirectories.length)
        throw new Error(
          'Codex Skills must be prepared by cohort ToolAgentRuntime and loaded through the guarded read_skill tool.',
        )
      if (Object.keys(plugins.mcpServers).length)
        throw new Error(
          'Codex MCP Plugins must be prepared by cohort ToolAgentRuntime and bridged as guarded host tools.',
        )
      bridge = codexTools({ request, options, controller, emit })
      await untilAborted(() => options.validateContext?.(), controller.signal)
      if (controller.signal.aborted) throw new InterruptedRun()
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      home = await mkdtemp(join(this.directory, 'run-'))
      const discover = request.discoverProjectInstructions === true
      const cwd = discover ? join(home, 'workspace') : home
      if (discover) {
        await stageInstructionWorkspace(
          request.directory,
          cwd,
          { files: ['AGENTS.override.md', 'AGENTS.md'] },
          controller.signal,
        )
        await untilAborted(() => options.validateContext?.(), controller.signal)
      }
      const configuration = codexConfiguration(
        request.agent,
        home,
        (this.dependencies.environment ?? runtimeEnvironment)(),
        this.accountHome,
      )
      await mkdir(configuration.env.TMPDIR!, { recursive: true, mode: 0o700 })
      if (!configuration.native)
        await writeFile(join(home, 'config.toml'), stringify(configuration.config), { mode: 0o600 })
      if (controller.signal.aborted) throw new InterruptedRun()
      // CLI overrides pin native routing without rewriting the account profile.
      client = (this.dependencies.client ?? ((options) => new CodexClient(options)))({
        cwd: home,
        env: configuration.env,
        ...(configuration.native
          ? { configOverrides: codexConfigOverrides(configuration.config) }
          : {}),
      })
      initializeSchema.parse(
        await untilAborted(
          () =>
            client!.request('initialize', {
              clientInfo: { name: 'cohort-desktop', version: clientVersion },
              capabilities: { experimentalApi: true, requestAttestation: false },
            }),
          controller.signal,
        ),
      )
      await untilAborted(() => client!.notify('initialized', {}), controller.signal)
      if (configuration.native) {
        const account = await untilAborted(() => readCodexAccount(client!), controller.signal)
        if (!account.authenticated)
          throw new Error(
            'Sign in to Codex in Settings > Providers before using this native account.',
          )
      }
      let selectedModel = configuration.model
      let contextWindow: number | undefined
      if (request.agent.contextTier != null) {
        if (!configuration.native || request.agent.contextTier !== 'long')
          throw new Error('Long context requires a native Codex account.')
        const models = await untilAborted(
          () =>
            codexModels(client!, {
              home: this.accountHome,
              env: configuration.env,
              signal: controller.signal,
            }),
          controller.signal,
        )
        const matched = catalogModel(models, selectedModel)
        contextWindow = matched?.contextWindows?.longTokens
        if (!matched || !contextWindow)
          throw new Error(
            'Codex no longer offers long context for this model. Refresh models or reset the context window.',
          )
        selectedModel = matched.id
      }
      const nativeConfig = configuration.native
        ? await untilAborted(
            () =>
              nativeCodexThreadConfiguration(
                client!,
                configuration.modelProvider,
                home!,
                request.systemPrompt,
              ),
            controller.signal,
          )
        : undefined
      // Native discovery requires a trusted environment. Trust only the staged workspace.
      const threadConfig = discover
        ? {
            ...nativeConfig,
            project_doc_max_bytes: 32 * 1024,
            project_root_markers: [],
            projects: { [cwd]: { trust_level: 'trusted' } },
          }
        : nativeConfig
      const thread = threadSchema.parse(
        await untilAborted(
          () =>
            client!.request('thread/start', {
              model: selectedModel,
              modelProvider: configuration.modelProvider,
              ...(threadConfig
                ? {
                    config: {
                      ...threadConfig,
                      ...(contextWindow ? { model_context_window: contextWindow } : {}),
                    },
                  }
                : {}),
              allowProviderModelFallback: false,
              cwd,
              approvalPolicy: 'on-request',
              sandbox: 'read-only',
              ephemeral: true,
              ...(discover ? {} : { environments: [] }),
              selectedCapabilityRoots: [],
              baseInstructions: request.systemPrompt,
              developerInstructions: `Repository access and all actions must use the ${CODEX_HOST_TOOL_PREFIX} host tools. Native tools, native Skills, and native MCP are disabled.`,
              dynamicTools: bridge!.dynamicTools,
            }),
          controller.signal,
        ),
      )
      if (thread.model !== selectedModel) throw new Error('Codex changed the requested model.')
      if (thread.modelProvider !== configuration.modelProvider)
        throw new Error('Codex changed the requested model Provider.')
      const text = formatReplayPrompt(request.history, request.prompt)
      const input = [
        { type: 'text', text, text_elements: [] },
        ...images.map((image) => ({
          type: 'image',
          url: `data:${image.mimeType};base64,${image.data}`,
        })),
      ]
      const started = turnStartSchema.parse(
        await untilAborted(
          () =>
            client!.request('turn/start', {
              threadId: thread.thread.id,
              input,
              effort: configuration.effort,
            }),
          controller.signal,
        ),
      )
      const events = new CodexEvents(thread.thread.id, started.turn.id, emit)
      while (!events.completed) {
        const message = await untilAborted(
          () => Promise.race([client!.next(), toolFailure]),
          controller.signal,
        )
        if (controller.signal.aborted) throw new InterruptedRun()
        if (message.id === undefined) events.accept(message)
        else {
          const id = message.id
          let response: Promise<void>
          if (message.method === 'item/tool/call') {
            response = bridge
              .call(message.params, thread.thread.id, started.turn.id)
              .then(async (result) => {
                if (!controller.signal.aborted) await client!.respond(id, result)
              })
          } else {
            emit({
              type: 'activity',
              id: `codex:${id}`,
              label: message.method,
              detail: 'Native Codex requests are disabled. Use cohort host tools.',
              status: 'denied',
            })
            response =
              message.method === 'item/commandExecution/requestApproval' ||
              message.method === 'item/fileChange/requestApproval'
                ? client.respond(id, { decision: 'decline' })
                : client.reject(
                    id,
                    'This request is not supported by cohort. Use guarded host tools.',
                  )
          }
          responses.add(response)
          void response.then(
            () => responses.delete(response),
            (error: unknown) => {
              responses.delete(response)
              if (
                !controller.signal.aborted &&
                !(events.completed && error instanceof InterruptedRun)
              ) {
                responseFailure = error
                rejectToolFailure(error)
              }
            },
          )
        }
      }
      bridge.stop()
      await untilAborted(() => options.validateContext?.(), controller.signal)
      if (controller.signal.aborted) throw new InterruptedRun()
      const result = collector.result()
      if (!result.messages.some((message) => message.content.trim()))
        throw new Error('Codex ended without an assistant response.')
      return result
    } catch (error) {
      failure = error
      if (controller.signal.aborted || error instanceof InterruptedRun) throw new InterruptedRun()
      emit({ type: 'error', message: errorMessage(error) })
      throw error
    } finally {
      try {
        bridge?.stop()
        controller.abort()
        const cleanup = await Promise.allSettled([
          Promise.resolve().then(() => active.close()),
          Promise.resolve().then(() => bridge?.drain()),
          Promise.allSettled(responses),
        ])
        const errors = cleanup
          .filter((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
          .map((entry) => errorMessage(entry.reason))
        if (active.releaseError) errors.push(errorMessage(active.releaseError))
        if (!failure && responseFailure) errors.push(errorMessage(responseFailure))
        if (home && cleanup[0]?.status === 'fulfilled') {
          try {
            await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
          } catch (error) {
            errors.push(errorMessage(error))
          }
        }
        if (errors.length) {
          active.shutdownError = new Error(
            `${failure ? `${errorMessage(failure)}\n` : ''}Codex shutdown failed: ${errors.join('\n')}`,
          )
          throw active.shutdownError
        }
      } finally {
        controller.signal.removeEventListener('abort', onAbort)
        options.signal?.removeEventListener('abort', cancel)
        this.runs.release(request.key)
        finish()
      }
    }
  }

  async abort(key: string): Promise<void> {
    const active = this.runs.get(key)
    active?.controller.abort()
    await active?.done
    if (active?.shutdownError) throw active.shutdownError
  }

  stop(): Promise<void> {
    return this.runs.stop((key) => this.abort(key))
  }
}
