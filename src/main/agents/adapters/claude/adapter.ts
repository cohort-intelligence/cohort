import { query, type Options, type Query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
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
import { stageInstructionWorkspace } from '../instruction-workspace'
import { ClaudeEvents } from './events'
import { claudeEffort, claudeEnvironment } from './provider'
import { claudeTools, COHORT_MCP_SERVER } from './tools'
import { bundledClaudeExecutable, ClaudeAccount } from './account'

const instructionFiles = [
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
  join('.claude', 'CLAUDE.md'),
  join('.claude', 'AGENTS.md'),
]
const ruleDirectory = join('.claude', 'rules')

function excludeAncestorInstructions(cwd: string): string[] {
  const exclusions: string[] = []
  for (let directory = dirname(cwd); ; directory = dirname(directory)) {
    const pattern = (path: string) =>
      join(directory, path)
        .split(sep)
        .join('/')
        .replace(/[[\]{}()*?+@!]/g, (character) => `[${character}]`)
    exclusions.push(...instructionFiles.map(pattern), `${pattern(ruleDirectory)}/**`)
    if (dirname(directory) === directory) return exclusions
  }
}

export type ClaudeQuery = AsyncIterable<SDKMessage> &
  Pick<Query, 'close'> &
  Partial<Pick<Query, 'return'>>
export type ClaudeQueryFactory = (parameters: Parameters<typeof query>[0]) => ClaudeQuery

export interface ClaudeAdapterDependencies {
  query?: ClaudeQueryFactory
  models?: ClaudeAccount['models']
  environment?: () => NodeJS.ProcessEnv
}

interface ActiveRun {
  controller: AbortController
  done: Promise<void>
  release(): void
  close(): void
  closeError?: unknown
  releaseError?: unknown
  shutdownError?: Error
}

export class ClaudeAdapter implements AgentRuntime {
  readonly kind = 'claude-code'
  private readonly runs = new ActiveRunTracker<ActiveRun>('Claude Code is shutting down.')

  constructor(
    private readonly directory: string,
    private readonly dependencies: ClaudeAdapterDependencies = {},
    private readonly accountDirectory = resolve(directory, 'account'),
  ) {}

  async connect(): Promise<AgentConnection> {
    this.runs.assertIdle()
    // Account authentication and model discovery belong to the selected Provider.
    return { status: 'ready', authenticated: false, error: null, models: [] }
  }

  async invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    this.runs.assertIdle()
    if (options.signal?.aborted) throw new InterruptedRun()
    const controller = new AbortController()
    let finish!: () => void
    let stream: ClaudeQuery | undefined
    let closed = false
    let released = false
    const active: ActiveRun = {
      controller,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      release: () => {
        if (!released) {
          released = true
          try {
            options.releaseApprovals?.()
          } catch (error) {
            active.releaseError = error
          }
        }
      },
      close: () => {
        if (!stream || closed) return
        closed = true
        try {
          stream.close()
        } catch (error) {
          active.closeError = error
        }
      },
    }
    this.runs.register(request.key, request.agent.concurrencyKey, active)
    const cancel = () => controller.abort()
    const onAbort = () => {
      active.release()
      active.close()
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    options.signal?.addEventListener('abort', cancel, { once: true })
    const collector = new AgentResultCollector()
    const emit = (event: Parameters<AgentResultCollector['event']>[0]) => {
      collector.event(event)
      options.onEvent?.(event)
    }
    let failure: unknown
    let bridge: ReturnType<typeof claudeTools> | undefined
    let configDirectory: string | undefined
    let instructionDirectory: string | undefined
    try {
      if (request.agent.provider?.type === 'anthropic') {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        configDirectory = await mkdtemp(join(this.directory, 'connection-'))
      }
      const profile =
        request.agent.provider?.type === 'claude-code' ? this.accountDirectory : configDirectory
      const env = claudeEnvironment(
        request.agent,
        (this.dependencies.environment ?? runtimeEnvironment)(),
        profile,
      )
      if (profile) await mkdir(env.TMPDIR!, { recursive: true, mode: 0o700 })
      const effort = claudeEffort(request.agent)
      if (request.attachments?.length || request.historyAttachments?.length)
        throw new Error(
          'Claude Code image attachments are not supported by this cohort harness yet.',
        )
      if (!request.agent.model?.trim())
        throw new Error('Claude Code requires an explicit non-empty model ID.')
      let model = request.agent.model
      if (request.agent.contextTier != null) {
        if (request.agent.provider?.type !== 'claude-code')
          throw new Error('Long context requires a native Claude Code account.')
        const account = new ClaudeAccount(this.accountDirectory, this.dependencies.environment)
        const models = await (this.dependencies.models?.(controller.signal) ??
          account.models(controller.signal))
        const variant = catalogModel(models, model)?.contextWindows?.longAliases?.[0]
        if (!variant || request.agent.contextTier !== 'long')
          throw new Error(
            'Claude Code no longer offers long context for this model. Refresh models or reset the context window.',
          )
        model = variant
      }
      if (request.history.length > MAX_REPLAY_CHARACTERS)
        throw new Error('This discussion exceeds the demo context limit. Start a new discussion.')
      const plugins = await untilAborted(() => resolveAgentPlugins(request), controller.signal)
      emitBlockedPlugins(plugins.blocked, collector, emit)
      if (plugins.skillDirectories.length)
        throw new Error(
          'Claude Code Skills must be prepared by cohort ToolAgentRuntime and loaded through the guarded read_skill tool.',
        )
      if (Object.keys(plugins.mcpServers).length)
        throw new Error(
          'Claude Code MCP Plugins must be prepared by cohort ToolAgentRuntime and bridged as guarded host tools.',
        )
      await untilAborted(() => options.validateContext?.(), controller.signal)
      if (controller.signal.aborted) throw new InterruptedRun()
      if (request.discoverProjectInstructions) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        instructionDirectory = await mkdtemp(join(this.directory, 'instructions-'))
        await stageInstructionWorkspace(
          request.directory,
          instructionDirectory,
          {
            files: instructionFiles,
            rules: [ruleDirectory],
            recursiveRules: true,
          },
          controller.signal,
        )
        await untilAborted(() => options.validateContext?.(), controller.signal)
      }
      bridge = claudeTools({ request, options, controller, emit })
      const sdkOptions: Options = {
        cwd: instructionDirectory ?? request.directory,
        model,
        effort,
        systemPrompt: request.systemPrompt,
        env,
        pathToClaudeCodeExecutable: this.dependencies.query ? undefined : bundledClaudeExecutable(),
        abortController: controller,
        tools: [],
        skills: [],
        plugins: [],
        settingSources: instructionDirectory ? ['project', 'local'] : [],
        strictMcpConfig: true,
        permissionMode: 'default',
        persistSession: false,
        includePartialMessages: true,
        enableFileCheckpointing: false,
        verbatimPrompts: true,
        maxTurns: 100,
        mcpServers: { [COHORT_MCP_SERVER]: bridge.server },
        canUseTool: bridge.canUseTool,
        hooks: bridge.hooks,
        settings: {
          autoMemoryEnabled: false,
          syncClaudeAiSkills: false,
          syncClaudeAiPlugins: false,
          ...(instructionDirectory
            ? { claudeMdExcludes: excludeAncestorInstructions(instructionDirectory) }
            : {}),
        },
      }
      // Deliberately no SDK resume/continue. cohort owns history; each invocation
      // starts isolated, so changes to credentials/model/context/tools cannot
      // reuse an incompatible SDK session or duplicate an already cached turn.
      const prompt = formatReplayPrompt(request.history, request.prompt)
      stream = (this.dependencies.query ?? query)({ prompt, options: sdkOptions })
      if (controller.signal.aborted) throw new InterruptedRun()
      const events = new ClaudeEvents(emit)
      const iterator = stream[Symbol.asyncIterator]()
      while (true) {
        const next = await untilAborted(() => iterator.next(), controller.signal)
        if (controller.signal.aborted) throw new InterruptedRun()
        if (next.done) break
        events.accept(next.value)
        if (events.completed) {
          bridge.stop()
          break
        }
      }
      if (!events.completed) throw new Error('Claude Code ended without a final result.')
      await untilAborted(() => options.validateContext?.(), controller.signal)
      if (controller.signal.aborted) throw new InterruptedRun()
      return collector.result()
    } catch (error) {
      failure = error
      if (controller.signal.aborted) throw new InterruptedRun()
      emit({ type: 'error', message: errorMessage(error) })
      throw error
    } finally {
      try {
        bridge?.stop()
        controller.abort()
        const cleanup = await Promise.allSettled([
          Promise.resolve().then(() => active.release()),
          Promise.resolve().then(async () => {
            active.close()
            // close() starts cleanup; return() waits for the native process to exit.
            await stream?.return?.(undefined)
          }),
          Promise.resolve().then(() => bridge?.server.instance.close()),
          Promise.resolve().then(() => bridge?.drain()),
        ])
        const errors = cleanup
          .filter((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
          .map((entry) => errorMessage(entry.reason))
        if (active.closeError) errors.push(errorMessage(active.closeError))
        if (active.releaseError) errors.push(errorMessage(active.releaseError))
        for (const directory of [instructionDirectory, configDirectory]) {
          if (!directory) continue
          try {
            await rm(directory, {
              recursive: true,
              force: true,
              maxRetries: 10,
              retryDelay: 100,
            })
          } catch (error) {
            errors.push(errorMessage(error))
          }
        }
        if (errors.length) {
          active.shutdownError = new Error(
            `${failure ? `${errorMessage(failure)}\n` : ''}Claude Code shutdown failed: ${errors.join('\n')}`,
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
