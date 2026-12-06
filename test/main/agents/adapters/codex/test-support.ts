import { vi } from 'vitest'
import { z } from 'zod'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import type { AgentRequest } from '../../../../../src/main/agents/runtime/interfaces/runtime'
import { CodexAdapter } from '../../../../../src/main/agents/adapters/codex/adapter'
import type {
  CodexMessage,
  CodexSession,
} from '../../../../../src/main/agents/adapters/codex/client'

export function codexRequest(overrides: Partial<AgentRequest> = {}): AgentRequest {
  return agentRequest({
    agent: {
      ...agentRequest().agent,
      provider: {
        type: 'openai',
        baseUrl: 'https://provider.example.invalid/v1',
        wireApi: 'responses',
      },
    },
    ...overrides,
  })
}

export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export function fakeCodex(automatic = true) {
  const queue: CodexMessage[] = []
  let waiter: { resolve(message: CodexMessage): void; reject(error: Error): void } | undefined
  let closed = false
  const session = {
    push(message: CodexMessage) {
      if (waiter) {
        waiter.resolve(message)
        waiter = undefined
      } else queue.push(message)
    },
    finish(status = 'completed', error: string | null = null, text = 'Final answer') {
      session.push({
        method: 'turn/completed',
        params: {
          threadId: 'thread',
          turn: {
            id: 'turn',
            status,
            error: error ? { message: error } : null,
            items: [{ type: 'agentMessage', id: 'answer', text }],
          },
        },
      })
    },
    tool(callId = 'call', tool = 'cohort_probe', args: unknown = {}) {
      session.push({
        id: `request:${callId}`,
        method: 'item/tool/call',
        params: {
          threadId: 'thread',
          turnId: 'turn',
          callId,
          namespace: null,
          tool,
          arguments: args,
        },
      })
    },
    request: vi.fn<CodexSession['request']>(async (method, params) => {
      switch (method) {
        case 'initialize':
          return { userAgent: 'Codex fixture' }
        case 'thread/start':
          return {
            thread: { id: 'thread' },
            model: z.object({ model: z.string() }).parse(params).model,
            modelProvider: z.object({ modelProvider: z.string() }).parse(params).modelProvider,
            sandbox: { type: 'readOnly', networkAccess: false },
          }
        case 'turn/start':
          if (automatic) session.finish()
          return { turn: { id: 'turn' } }
        case 'account/read':
          return { account: null, requiresOpenaiAuth: true }
        case 'model/list':
          return {
            data: [
              {
                id: 'codex-fixture-model',
                model: 'codex-fixture-model',
                displayName: 'Codex fixture model',
                hidden: false,
                supportedReasoningEfforts: [
                  { reasoningEffort: 'low' },
                  { reasoningEffort: 'high' },
                ],
                defaultReasoningEffort: 'high',
                inputModalities: ['text', 'image', 'audio'],
                isDefault: true,
              },
            ],
            nextCursor: null,
          }
        case 'config/read':
          return { config: { mcp_servers: {}, plugins: {} } }
        default:
          throw new Error(`Unexpected fixture request: ${method}`)
      }
    }),
    notify: vi.fn<CodexSession['notify']>(async () => {}),
    respond: vi.fn<CodexSession['respond']>(async () => {}),
    reject: vi.fn<CodexSession['reject']>(async () => {}),
    next: vi.fn<CodexSession['next']>(() => {
      if (closed) return Promise.reject(new Error('Fixture app-server closed.'))
      const message = queue.shift()
      if (message) return Promise.resolve(message)
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject }
      })
    }),
    close: vi.fn<CodexSession['close']>(async () => {
      closed = true
      waiter?.reject(new Error('Fixture app-server closed.'))
      waiter = undefined
    }),
  }
  return session
}

export async function codexFixture(automatic = true) {
  const directory = await temporaryDirectory()
  const sessions: ReturnType<typeof fakeCodex>[] = []
  const client = vi.fn(() => {
    const session = fakeCodex(automatic)
    sessions.push(session)
    return session
  })
  const adapter = new CodexAdapter(directory, { client, environment: () => ({ PATH: 'keep' }) })
  return { adapter, client, sessions, directory }
}
