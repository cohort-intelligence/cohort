import { readdir } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CodexAdapter } from '../../../../../src/main/agents/adapters/codex/adapter'
import type { CodexClientOptions } from '../../../../../src/main/agents/adapters/codex/client'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import * as plugins from '../../../../../src/main/agents/runtime/plugins'
import { codexFixture, codexRequest, deferred, fakeCodex } from './test-support'
import { temporaryDirectory } from '../../../../support/project'

const object = (value: unknown) => z.record(z.string(), z.unknown()).parse(value)

describe('Codex portable invocation contract', () => {
  it.each([false, true])(
    'returns a final result with streaming consumer %s and closes the isolated client',
    async (streaming) => {
      const f = await codexFixture()
      const events: AgentEvent[] = []
      const result = await f.adapter.invoke(
        codexRequest(),
        streaming ? { onEvent: (event) => events.push(event) } : {},
      )
      expect(result).toEqual({
        content: 'Final answer',
        messages: [{ id: 'answer', content: 'Final answer' }],
        reasoning: [],
        warnings: [],
      })
      if (streaming)
        expect(events).toContainEqual({ type: 'message', id: 'answer', content: 'Final answer' })
      expect(f.sessions[0]!.close).toHaveBeenCalledOnce()
      expect(await readdir(f.directory)).toEqual([])
      await f.adapter.stop()
    },
  )

  it('replays all app-owned history in a fresh thread with updated configuration and imported images', async () => {
    const directory = await temporaryDirectory()
    const launches: CodexClientOptions[] = []
    const sessions: ReturnType<typeof fakeCodex>[] = []
    const adapter = new CodexAdapter(directory, {
      client: (options) => {
        launches.push(options)
        const session = fakeCodex()
        sessions.push(session)
        return session
      },
    })
    const request = codexRequest({
      history: 'First question\nFirst answer',
      directory: 'real-repository-directory',
      attachments: [{ type: 'blob', data: 'current-image', mimeType: 'image/png' }],
      historyAttachments: [{ type: 'blob', data: 'earlier-image', mimeType: 'image/jpeg' }],
    })
    await adapter.invoke(request)
    await adapter.invoke({
      ...request,
      agent: {
        ...request.agent,
        model: 'changed-model',
        reasoningEffort: 'max',
        apiKey: 'selected-fixture-key',
      },
      systemPrompt: 'Changed instructions',
      sessionContext: 'changed',
    })
    expect(launches[0]!.cwd).not.toBe(request.directory)
    expect(launches[1]!.cwd).not.toBe(launches[0]!.cwd)
    expect(launches[1]!.env.COHORT_CODEX_API_KEY).toBe('selected-fixture-key')
    const thread = object(
      sessions[1]!.request.mock.calls.find(([method]) => method === 'thread/start')![1],
    )
    expect(thread).toMatchObject({
      model: 'changed-model',
      modelProvider: 'cohort',
      baseInstructions: 'Changed instructions',
      ephemeral: true,
      environments: [],
      selectedCapabilityRoots: [],
      sandbox: 'read-only',
    })
    expect(thread).not.toHaveProperty('resume')
    const turn = object(
      sessions[1]!.request.mock.calls.find(([method]) => method === 'turn/start')![1],
    )
    expect(turn).toMatchObject({
      effort: 'max',
      input: [
        {
          type: 'text',
          text: 'Earlier messages in this discussion:\nFirst question\nFirst answer\n\nGive a concise result.',
          text_elements: [],
        },
        { type: 'image', url: 'data:image/jpeg;base64,earlier-image' },
        { type: 'image', url: 'data:image/png;base64,current-image' },
      ],
    })
    await adapter.stop()
  })

  it.each([null, '', ' '])(
    'requires an explicit model before opening a client (%s)',
    async (model) => {
      const f = await codexFixture()
      const request = codexRequest()
      request.agent.model = model
      await expect(f.adapter.invoke(request)).rejects.toThrow('explicit non-empty model ID')
      expect(f.client).not.toHaveBeenCalled()
      expect(await readdir(f.directory)).toEqual([])
    },
  )

  it('rejects oversized history without silently truncating and accepts the exact limit', async () => {
    const f = await codexFixture()
    await expect(f.adapter.invoke(codexRequest({ history: 'x'.repeat(96_001) }))).rejects.toThrow(
      'context limit',
    )
    expect(f.client).not.toHaveBeenCalled()
    await f.adapter.invoke(codexRequest({ history: 'x'.repeat(96_000) }))
    const turn = object(
      f.sessions[0]!.request.mock.calls.find(([method]) => method === 'turn/start')![1],
    )
    expect(JSON.stringify(turn)).toContain('x'.repeat(96_000))
  })

  it('reports blocked Plugins and refuses native Skill and MCP bindings before opening a client', async () => {
    const f = await codexFixture()
    const resolve = vi.spyOn(plugins, 'resolveAgentPlugins')
    try {
      const warning = { pluginId: 'blocked', message: 'Read-only MCP was blocked.' }
      resolve.mockResolvedValueOnce({
        skillDirectories: [],
        skillState: [],
        mcpServers: {},
        blocked: [warning],
      })
      await expect(f.adapter.invoke(codexRequest())).resolves.toHaveProperty('warnings', [warning])
      resolve.mockResolvedValueOnce({
        skillDirectories: ['skill-directory'],
        skillState: ['hash'],
        mcpServers: {},
        blocked: [],
      })
      await expect(f.adapter.invoke(codexRequest())).rejects.toThrow(
        'Skills must be prepared by Cohort ToolAgentRuntime',
      )
      resolve.mockResolvedValueOnce({
        skillDirectories: [],
        skillState: [],
        mcpServers: { unsafe: { type: 'http', url: 'https://unsafe.invalid' } },
        blocked: [],
      })
      await expect(f.adapter.invoke(codexRequest())).rejects.toThrow('ToolAgentRuntime')
      expect(f.client).toHaveBeenCalledOnce()
    } finally {
      resolve.mockRestore()
    }
  })

  it.each(['initialize', 'model', 'sandbox'] as const)(
    'fails closed for an invalid %s handshake',
    async (phase) => {
      const f = await codexFixture()
      f.client.mockImplementation(() => {
        const session = fakeCodex()
        const original = session.request.getMockImplementation()!
        session.request.mockImplementation(async (method, params) => {
          if (phase === 'initialize' && method === 'initialize') return {}
          const value = await original(method, params)
          if (method === 'thread/start') {
            const thread = object(value)
            if (phase === 'model') return { ...thread, model: 'changed-model' }
            if (phase === 'sandbox') return { ...thread, sandbox: { type: 'dangerFullAccess' } }
          }
          return value
        })
        f.sessions.push(session)
        return session
      })
      await expect(f.adapter.invoke(codexRequest())).rejects.toThrow()
      expect(f.sessions[0]!.request.mock.calls.some(([method]) => method === 'turn/start')).toBe(
        false,
      )
      expect(f.sessions[0]!.close).toHaveBeenCalledOnce()
    },
  )

  it('cancels an outstanding context validation before spawning a process', async () => {
    const f = await codexFixture()
    const validated = deferred()
    const validation = deferred()
    const release = vi.fn()
    const run = f.adapter.invoke(codexRequest(), {
      validateContext: async () => {
        validated.resolve()
        await validation.promise
      },
      releaseApprovals: release,
    })
    const stopped = expect(run).rejects.toThrow('Stopped')
    await validated.promise
    await f.adapter.abort('conversation')
    await stopped
    validation.resolve()
    expect(release).toHaveBeenCalledOnce()
    expect(f.client).not.toHaveBeenCalled()
  })

  it('keeps conversation and Agent leases until cancellation and client shutdown finish', async () => {
    const f = await codexFixture(false)
    const entered = deferred()
    const closeGate = deferred()
    f.client.mockImplementation(() => {
      const session = fakeCodex(false)
      session.next.mockImplementation(() => {
        entered.resolve()
        return new Promise(() => {})
      })
      session.close.mockImplementation(() => closeGate.promise)
      f.sessions.push(session)
      return session
    })
    const controller = new AbortController()
    const request = codexRequest()
    const release = vi.fn()
    const run = f.adapter.invoke(request, { signal: controller.signal, releaseApprovals: release })
    const stopped = expect(run).rejects.toThrow('Stopped')
    await entered.promise
    await expect(f.adapter.invoke(request)).rejects.toThrow('conversation already')
    await expect(f.adapter.invoke({ ...request, key: 'another-conversation' })).rejects.toThrow(
      'Agent already',
    )
    controller.abort()
    const finished = vi.fn()
    const abort = f.adapter.abort(request.key).then(finished)
    await vi.waitFor(() => expect(f.sessions[0]!.close).toHaveBeenCalledOnce())
    expect(release).toHaveBeenCalledOnce()
    expect(finished).not.toHaveBeenCalled()
    await expect(f.adapter.invoke(request)).rejects.toThrow('conversation already')
    closeGate.resolve()
    await abort
    await stopped
    expect(finished).toHaveBeenCalledOnce()
    expect(await readdir(f.directory)).toEqual([])
  })

  it.each(['cancel', 'complete', 'failure'] as const)(
    'drains actual host handlers before releasing the Agent on %s',
    async (outcome) => {
      const f = await codexFixture(false)
      const entered = deferred()
      const cleaning = deferred()
      const cleaned = deferred()
      const ended = vi.fn()
      f.client.mockImplementation(() => {
        const session = fakeCodex(false)
        const original = session.request.getMockImplementation()!
        session.request.mockImplementation(async (method, params) => {
          const result = await original(method, params)
          if (method === 'turn/start') session.tool()
          return result
        })
        f.sessions.push(session)
        return session
      })
      const request = codexRequest({
        tools: [
          {
            name: 'probe',
            handler: async (_args, context) => {
              const signal = context.signal
              if (!signal) throw new Error('Host tool has no cancellation signal.')
              entered.resolve()
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve(), { once: true }),
              )
              cleaning.resolve()
              await cleaned.promise
              ended()
              return 'cleaned'
            },
          },
        ],
        access: { readOnly: false, scope: [], allowedHostTools: ['probe'] },
      })
      const done = vi.fn()
      const run = f.adapter
        .invoke(request, { authorize: async () => ({ kind: 'approve-once' }) })
        .then((result) => {
          done()
          return result
        })
      const settled =
        outcome === 'complete'
          ? expect(run).resolves.toHaveProperty('content', 'Final answer')
          : expect(run).rejects.toThrow(outcome === 'failure' ? 'backend failed' : 'Stopped')
      await entered.promise
      const abort = outcome === 'cancel' ? f.adapter.abort(request.key) : undefined
      if (outcome !== 'cancel')
        f.sessions[0]!.finish(
          outcome === 'failure' ? 'failed' : 'completed',
          outcome === 'failure' ? 'backend failed' : null,
        )
      await cleaning.promise
      expect(ended).not.toHaveBeenCalled()
      expect(done).not.toHaveBeenCalled()
      await expect(f.adapter.invoke(request)).rejects.toThrow('conversation already')
      cleaned.resolve()
      await abort
      await settled
      expect(ended).toHaveBeenCalledOnce()
      expect(f.sessions[0]!.close).toHaveBeenCalledOnce()
    },
  )

  it('rejects native approval, input and credential requests without asking or executing tools', async () => {
    const f = await codexFixture(false)
    f.client.mockImplementation(() => {
      const session = fakeCodex(false)
      const original = session.request.getMockImplementation()!
      session.request.mockImplementation(async (method, params) => {
        const result = await original(method, params)
        if (method === 'turn/start') {
          for (const [index, native] of [
            'item/commandExecution/requestApproval',
            'item/fileChange/requestApproval',
            'item/permissions/requestApproval',
            'item/tool/requestUserInput',
            'mcpServer/elicitation/request',
            'account/chatgptAuthTokens/refresh',
          ].entries())
            session.push({
              id: index,
              method: native,
              params: { threadId: 'thread', turnId: 'turn' },
            })
          session.finish()
        }
        return result
      })
      f.sessions.push(session)
      return session
    })
    const authorize = vi.fn()
    const ask = vi.fn()
    const events: AgentEvent[] = []
    await f.adapter.invoke(codexRequest(), {
      authorize,
      ask,
      onEvent: (event) => events.push(event),
    })
    expect(authorize).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
    expect(f.sessions[0]!.respond.mock.calls).toEqual([
      [0, { decision: 'decline' }],
      [1, { decision: 'decline' }],
    ])
    expect(f.sessions[0]!.reject).toHaveBeenCalledTimes(4)
    expect(
      events.filter((event) => event.type === 'activity' && event.status === 'denied'),
    ).toHaveLength(6)
  })

  it('does not hide an app-server response failure behind a premature successful turn', async () => {
    const f = await codexFixture(false)
    f.client.mockImplementation(() => {
      const session = fakeCodex(false)
      const original = session.request.getMockImplementation()!
      session.request.mockImplementation(async (method, params) => {
        const result = await original(method, params)
        if (method === 'turn/start') {
          session.push({ id: 'native', method: 'item/fileChange/requestApproval', params: {} })
          session.finish()
        }
        return result
      })
      session.respond.mockRejectedValue(new Error('Response pipe failed.'))
      return session
    })
    await expect(f.adapter.invoke(codexRequest())).rejects.toThrow('Response pipe failed')
  })

  it.each(['close', 'release'] as const)(
    'surfaces %s cleanup failures on invoke and abort',
    async (phase) => {
      const f = await codexFixture(false)
      const entered = deferred()
      f.client.mockImplementation(() => {
        const session = fakeCodex(false)
        session.next.mockImplementation(() => {
          entered.resolve()
          return new Promise(() => {})
        })
        if (phase === 'close') session.close.mockRejectedValue(new Error('close failed'))
        return session
      })
      const run = f.adapter.invoke(codexRequest(), {
        releaseApprovals: () => {
          if (phase === 'release') throw new Error('release failed')
        },
      })
      const stopped = expect(run).rejects.toThrow(`${phase} failed`)
      await entered.promise
      await expect(f.adapter.abort('conversation')).rejects.toThrow(`${phase} failed`)
      await stopped
    },
  )
})
