// A single-use child. No Electron imports, inherited login, project path or CLI arguments.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  Agent,
  Cursor,
  AuthenticationError,
  RateLimitError,
  NetworkError,
  emptyFs,
  JsonlLocalAgentStore,
  type SDKCustomTool,
  type Run,
} from '@cursor/sdk'
import type { CursorMessage, CursorReply, CursorRequest, CursorToolResult } from './protocol'

function send(message: CursorMessage): Promise<void> {
  return new Promise((resolve, reject) => {
    process.send!(message, undefined, undefined, (error: Error | null) =>
      error ? reject(error) : resolve(),
    )
  })
}

const pending = new Map<string, (result: CursorToolResult) => void>()
let run: Run | undefined
const controller = new AbortController()
process.once('disconnect', () => {
  controller.abort()
  if (!run) process.exit(1)
  // Allow a cooperative stop, with a bounded fallback if the parent itself exited.
  setTimeout(() => process.exit(1), 400).unref()
  void run.cancel().then(
    () => process.exit(0),
    () => process.exit(1),
  )
})

async function execute(request: CursorRequest): Promise<CursorMessage> {
  if (request.type === 'login') {
    const { apiKey } = await Cursor.auth.login({
      apiKeyName: 'cohort',
      store: null,
      signal: controller.signal,
      openBrowser: async (url) => send({ type: 'login-url', url }),
    })
    return { type: 'login', apiKey }
  }
  const { apiKey } = request
  if (request.type === 'catalogue') {
    await Cursor.me({ apiKey })
    try {
      const available = await Cursor.models.list({ apiKey })
      const models = available.map(({ id, displayName }) => ({
        id,
        name: displayName || id,
        supportsVision: false,
        supportsReasoningEffort: false,
      }))
      return { type: 'catalogue', models, unavailable: false }
    } catch {
      return { type: 'catalogue', models: [], unavailable: true }
    }
  }

  const { model, tools, prompt } = request
  if (!(await Cursor.models.list({ apiKey })).some((item) => item.id === model))
    return { type: 'error', reason: 'model' }
  const customTools: Record<string, SDKCustomTool> = Object.create(null)
  for (const { name, ...definition } of tools) {
    customTools[name] = {
      ...definition,
      async execute(args, context) {
        const id = context.toolCallId ?? randomUUID()
        if (
          pending.has(id) ||
          pending.size >= 32 ||
          context.signal?.aborted ||
          JSON.stringify(args).length > 2_097_152
        )
          throw new Error('Invalid or cancelled Cursor tool request.')
        const reply = new Promise<CursorToolResult>((resolve) => pending.set(id, resolve))
        // An abandoned approval must never authorize an action later in this turn.
        const cancel = () => {
          void send({ type: 'error', reason: 'cancelled' }).catch(() => {})
        }
        context.signal?.addEventListener('abort', cancel, { once: true })
        try {
          await send({ type: 'call', id, name, args })
          return await reply
        } finally {
          context.signal?.removeEventListener('abort', cancel)
          pending.delete(id)
        }
      },
    }
  }
  const cwd = process.cwd()
  const agent = await Agent.create({
    apiKey,
    model: { id: model },
    tools: tools.length ? ['mcp'] : [],
    local: {
      cwd,
      fs: emptyFs(),
      settingSources: [],
      customTools,
      enableAgentRetries: false,
      store: new JsonlLocalAgentStore(join(cwd, 'state')),
      onToolApproval: async () => ({
        kind: 'rejected',
        reason: 'Only cohort tools are available.',
      }),
    },
  })
  try {
    run = await agent.send(prompt, {
      limits: { maxSteps: 100 },
      onDelta: async ({ update }) => {
        if (update.type === 'text-delta' || update.type === 'thinking-delta')
          await send({
            type: 'delta',
            text: update.text,
            thinking: update.type === 'thinking-delta',
          })
      },
    })
    const reply = await run.wait()
    if (reply.status !== 'finished')
      return { type: 'error', reason: reply.status === 'cancelled' ? 'cancelled' : 'run' }
    const usage = reply.usage
    return {
      type: 'done',
      result: reply.result ?? '',
      usage: usage
        ? {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedInputTokens: usage.cacheReadTokens,
            reasoningTokens: usage.reasoningTokens,
          }
        : undefined,
    }
  } finally {
    await agent[Symbol.asyncDispose]()
  }
}

process.once('message', (request: CursorRequest) => {
  process.on('message', (reply: CursorReply) => {
    if (reply.type === 'result') pending.get(reply.id)?.(reply.result)
  })
  // SDK errors may include a request body or key. Only send a fixed error category.
  void execute(request)
    .catch(
      (error: unknown): CursorMessage => ({
        type: 'error',
        reason:
          error instanceof AuthenticationError
            ? 'auth'
            : error instanceof RateLimitError
              ? 'quota'
              : error instanceof NetworkError
                ? 'network'
                : request.type === 'run'
                  ? 'run'
                  : 'setup',
      }),
    )
    .then(send)
    .then(
      () => process.exit(0),
      () => process.exit(1),
    )
})
