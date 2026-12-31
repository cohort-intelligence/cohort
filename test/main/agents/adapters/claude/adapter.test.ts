import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import { ToolAgentRuntime } from '../../../../../src/main/tools/agent-runtime'
import { ToolServices } from '../../../../../src/main/tools/services'
import { toolSessionId } from '../../../../../src/main/storage/paths'
import * as plugins from '../../../../../src/main/agents/runtime/plugins'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import type { AgentTool } from '../../../../../src/main/agents/runtime/interfaces/tools'
import {
  ClaudeAdapter,
  type ClaudeQueryFactory,
} from '../../../../../src/main/agents/adapters/claude/adapter'

function frame(value: unknown): SDKMessage {
  return value as SDKMessage
}
function success(text = 'Final answer') {
  return frame({
    type: 'result',
    subtype: 'success',
    result: text,
    uuid: 'result',
    is_error: false,
    permission_denials: [],
  })
}
function sdk(messages: SDKMessage[] = [success()]) {
  const close = vi.fn()
  const query = vi.fn<ClaudeQueryFactory>(() => ({
    close,
    async *[Symbol.asyncIterator]() {
      yield* messages
    },
  }))
  return {
    close,
    query,
    adapter: new ClaudeAdapter('unused', { query, environment: () => ({ PATH: 'keep' }) }),
  }
}
function deferred() {
  let resolve!: () => void
  return {
    promise: new Promise<void>((done) => {
      resolve = done
    }),
    resolve: () => resolve(),
  }
}

function sdkWithPendingTool(outcome: 'success' | 'failure' = 'success') {
  const started = deferred()
  const cleaning = deferred()
  const cleaned = deferred()
  const streamEnded = deferred()
  const { adapter, query, close } = sdk()
  const client = new Client({ name: 'claude-lifecycle-test', version: '1.0.0' })
  const finished = vi.fn()
  query.mockImplementationOnce(({ options }) => ({
    close: () => {
      close()
      streamEnded.resolve()
    },
    async *[Symbol.asyncIterator]() {
      const bridge = options!.mcpServers!.cohort!
      if (bridge.type !== 'sdk') throw new Error('Expected the in-process cohort bridge.')
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      await bridge.instance.connect(serverTransport)
      await client.connect(clientTransport)
      void client.callTool({ name: 'mutate', arguments: {} }).catch(() => {})
      await streamEnded.promise
      yield outcome === 'success'
        ? success()
        : frame({ type: 'result', subtype: 'error_max_turns', errors: ['Turn limit'] })
    },
  }))
  const handler = vi.fn<NonNullable<AgentTool['handler']>>(async (_args, context) => {
    const signal = context.signal
    if (!signal) throw new Error('Expected the bridged host tool cancellation signal.')
    started.resolve()
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
    cleaning.resolve()
    await cleaned.promise
    finished()
    return 'cleaned'
  })
  return {
    adapter,
    client,
    started,
    cleaning,
    cleaned,
    streamEnded,
    finished,
    request: agentRequest({
      tools: [{ name: 'mutate', handler }],
      access: { readOnly: false, scope: [], allowedHostTools: ['mutate'] },
    }),
  }
}

describe('Claude Code portable invocation contract', () => {
  it('uses the exact native long variant only when requested and still offered', async () => {
    const { query } = sdk()
    const models = vi.fn(async () => [
      { id: 'sonnet', name: 'Sonnet', contextWindows: { longAliases: ['sonnet[1m]'] } },
    ])
    const adapter = new ClaudeAdapter(await temporaryDirectory(), { query, models })
    const request = agentRequest()
    request.agent.provider = { type: 'claude-code' }
    request.agent.model = 'sonnet'
    await adapter.invoke(request)
    expect(models).not.toHaveBeenCalled()
    request.agent.contextTier = 'long'
    await adapter.invoke(request)
    expect(query.mock.calls.map(([input]) => input.options?.model)).toEqual([
      'sonnet',
      'sonnet[1m]',
    ])
    models.mockResolvedValueOnce([])
    await expect(adapter.invoke(request)).rejects.toThrow(/no longer offers long context/)
    expect(query).toHaveBeenCalledTimes(2)
    await adapter.stop()
  })

  it.each([false, true])(
    'collects the same final answer with streaming consumer %s',
    async (streaming) => {
      const { adapter, query, close } = sdk()
      const events: AgentEvent[] = []
      const result = await adapter.invoke(
        agentRequest(),
        streaming ? { onEvent: (event) => events.push(event) } : {},
      )
      expect(result.content).toBe('Final answer')
      expect(result.reasoning).toEqual([])
      if (streaming)
        expect(events).toContainEqual({ type: 'message', id: 'result', content: 'Final answer' })
      const options = query.mock.calls[0]![0].options!
      expect(options).toMatchObject({
        tools: [],
        skills: [],
        plugins: [],
        settingSources: [],
        strictMcpConfig: true,
        permissionMode: 'default',
        persistSession: false,
        includePartialMessages: true,
        verbatimPrompts: true,
      })
      expect(options).not.toHaveProperty('resume')
      expect(options).not.toHaveProperty('continue')
      expect(close).toHaveBeenCalledOnce()
    },
  )

  it('replays full cohort history in every new isolated query and honors changed settings', async () => {
    const { adapter, query } = sdk()
    await adapter.invoke(agentRequest({ history: 'First user message' }))
    const next = agentRequest({
      history: 'First user message\nFirst response',
      sessionContext: 'changed',
    })
    next.agent.model = 'custom-model-id'
    next.agent.reasoningEffort = 'high'
    next.systemPrompt = 'Updated system prompt'
    next.agent.provider = { type: 'anthropic', baseUrl: 'https://custom.invalid' }
    next.agent.apiKey = 'selected-key'
    await adapter.invoke(next)
    expect(query.mock.calls[0]![0].prompt).toBe(
      'Earlier messages in this discussion:\nFirst user message\n\nGive a concise result.',
    )
    expect(query.mock.calls[1]![0]).toMatchObject({
      prompt: expect.stringContaining('First response'),
      options: {
        model: 'custom-model-id',
        effort: 'high',
        systemPrompt: 'Updated system prompt',
        env: { ANTHROPIC_API_KEY: 'selected-key', ANTHROPIC_BASE_URL: 'https://custom.invalid' },
      },
    })
    expect(query.mock.calls[0]![0].options!.mcpServers!.cohort).not.toBe(
      query.mock.calls[1]![0].options!.mcpServers!.cohort,
    )
  })

  it.each(['attachments', 'historyAttachments'] as const)(
    'rejects %s before query instead of dropping images',
    async (field) => {
      const { adapter, query } = sdk()
      await expect(
        adapter.invoke(
          agentRequest({ [field]: [{ type: 'blob', data: 'image', mimeType: 'image/png' }] }),
        ),
      ).rejects.toThrow('image attachments')
      expect(query).not.toHaveBeenCalled()
    },
  )

  it.each([null, '', ' '])('requires an explicit Claude model before query (%s)', async (model) => {
    const { adapter, query } = sdk()
    const request = agentRequest()
    request.agent.model = model
    await expect(adapter.invoke(request)).rejects.toThrow('explicit non-empty model ID')
    expect(query).not.toHaveBeenCalled()
  })

  it('rejects oversized history before query without silently truncating it', async () => {
    const { adapter, query } = sdk()
    await expect(adapter.invoke(agentRequest({ history: 'x'.repeat(96_001) }))).rejects.toThrow(
      'exceeds the demo context limit',
    )
    expect(query).not.toHaveBeenCalled()
    await expect(
      adapter.invoke(agentRequest({ history: 'x'.repeat(96_000) })),
    ).resolves.toHaveProperty('content')
    expect(query.mock.calls[0]![0].prompt as string).toContain('x'.repeat(96_000))
  })

  it('rejects unbridged Skill directories before querying', async () => {
    const spy = vi.spyOn(plugins, 'resolveAgentPlugins').mockResolvedValueOnce({
      skillDirectories: ['selected-skill'],
      skillState: ['state'],
      mcpServers: {},
      blocked: [],
    })
    try {
      const { adapter, query } = sdk()
      await expect(adapter.invoke(agentRequest())).rejects.toThrow(
        'Skills must be prepared by cohort ToolAgentRuntime',
      )
      expect(query).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('loads a cohort-assigned Skill through the Claude tool bridge without native discovery', async () => {
    const directory = await temporaryDirectory()
    const instructions = 'Use the purple review checklist.'
    await writeFile(
      join(directory, 'SKILL.md'),
      `---\nname: review\ndescription: Review checklist\n---\n${instructions}`,
    )
    const { adapter, query, close } = sdk()
    query.mockImplementationOnce(({ options }) => ({
      close,
      async *[Symbol.asyncIterator]() {
        expect(options).toMatchObject({ skills: [], plugins: [], settingSources: [], tools: [] })
        expect(options?.systemPrompt).toContain('Review checklist')
        expect(options?.systemPrompt).not.toContain(instructions)
        const server = options!.mcpServers!.cohort!
        if (server.type !== 'sdk') throw new Error('Expected the cohort tool bridge.')
        const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
        const client = new Client({ name: 'claude-skills-fixture', version: '1.0.0' })
        await server.instance.connect(serverTransport)
        await client.connect(clientTransport)
        try {
          const result = await client.callTool({
            name: 'read_skill',
            arguments: { skillId: 'review', path: 'SKILL.md' },
          })
          expect(result.isError).toBe(false)
          expect(result.content).toEqual([
            { type: 'text', text: expect.stringContaining(instructions) },
          ])
          yield success('Used the assigned Skill.')
        } finally {
          await client.close()
        }
      },
    }))
    const runtime = new ToolAgentRuntime(adapter, new ToolServices(directory))
    const request = agentRequest({
      directory,
      tooling: {
        enabled: true,
        sessionId: toolSessionId('project', 'claude-skills'),
        settings: { builtins: [], permissions: {} },
      },
    })
    request.agent = { ...request.agent, provider: { type: 'claude-code' } }
    request.plugins = [{ id: 'review', type: 'skill', name: 'Review', directory, enabled: true }]
    try {
      await expect(runtime.invoke(request)).resolves.toHaveProperty(
        'content',
        'Used the assigned Skill.',
      )
    } finally {
      await runtime.stop()
    }
  })

  const mcp = {
    id: 'external',
    name: 'External',
    type: 'mcp' as const,
    transport: 'http' as const,
    enabled: true,
    command: '',
    args: [],
    environment: [],
    url: 'https://example.invalid/mcp',
  }
  it('preserves shared read-only Plugin warnings without connecting external MCP', async () => {
    const { adapter, query } = sdk()
    const onEvent = vi.fn()
    const result = await adapter.invoke(agentRequest({ plugins: [mcp] }), { onEvent })
    expect(result.warnings).toEqual([
      { pluginId: 'external', message: expect.stringContaining('read-only policy') },
    ])
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Plugin unavailable', status: 'denied' }),
    )
    expect(Object.keys(query.mock.calls[0]![0].options!.mcpServers!)).toEqual(['cohort'])
  })

  it('requires external MCP execution to pass through cohort ToolAgentRuntime', async () => {
    const { adapter, query } = sdk()
    await expect(
      adapter.invoke(
        agentRequest({
          plugins: [mcp],
          access: { readOnly: false, scope: [], allowedHostTools: [] },
        }),
      ),
    ).rejects.toThrow('ToolAgentRuntime')
    expect(query).not.toHaveBeenCalled()
  })

  it('surfaces CLI, auth and premature-stream errors without successful fallback', async () => {
    const { adapter, query, close } = sdk()
    query.mockImplementationOnce(() => {
      throw new Error('Claude CLI executable is missing')
    })
    await expect(adapter.invoke(agentRequest())).rejects.toThrow('CLI executable is missing')
    query.mockImplementationOnce(() => ({
      close,
      async *[Symbol.asyncIterator]() {
        throw new Error('Sign in to Claude Code')
      },
    }))
    await expect(adapter.invoke(agentRequest())).rejects.toThrow('Sign in to Claude Code')
    query.mockImplementationOnce(() => ({ close, async *[Symbol.asyncIterator]() {} }))
    await expect(adapter.invoke(agentRequest())).rejects.toThrow('without a final result')
  })

  it('revalidates context before starting and before accepting completion', async () => {
    const { adapter, query } = sdk()
    const validateContext = vi.fn().mockRejectedValueOnce(new Error('Task revoked'))
    await expect(adapter.invoke(agentRequest(), { validateContext })).rejects.toThrow(
      'Task revoked',
    )
    expect(query).not.toHaveBeenCalled()
    validateContext
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Context changed'))
    await expect(adapter.invoke(agentRequest(), { validateContext })).rejects.toThrow(
      'Context changed',
    )
  })

  it('rejects pre-cancellation without starting the SDK', async () => {
    const { adapter, query } = sdk()
    const controller = new AbortController()
    controller.abort()
    await expect(adapter.invoke(agentRequest(), { signal: controller.signal })).rejects.toThrow(
      'Stopped by the user',
    )
    expect(query).not.toHaveBeenCalled()
  })

  it.each(['signal', 'abort', 'stop'] as const)(
    'cancels a stuck stream using %s and releases approvals',
    async (method) => {
      const gate = deferred()
      const { adapter, query, close } = sdk()
      query.mockImplementationOnce(() => ({
        close,
        async *[Symbol.asyncIterator]() {
          await gate.promise
          yield success()
        },
      }))
      const releaseApprovals = vi.fn()
      const controller = new AbortController()
      const running = adapter.invoke(agentRequest(), {
        signal: controller.signal,
        releaseApprovals,
      })
      const rejected = expect(running).rejects.toThrow('Stopped by the user')
      await vi.waitFor(() => expect(query).toHaveBeenCalledOnce())
      if (method === 'signal') controller.abort()
      else if (method === 'abort') await adapter.abort('conversation')
      else await adapter.stop()
      await rejected
      expect(close).toHaveBeenCalledOnce()
      expect(releaseApprovals).toHaveBeenCalledOnce()
      gate.resolve()
      await expect(adapter.invoke(agentRequest())).resolves.toMatchObject({
        content: 'Final answer',
      })
    },
  )

  it.each(['signal', 'abort', 'stop'] as const)(
    'holds invocation locks until cancelled host cleanup finishes using %s',
    async (method) => {
      const { adapter, request, client, started, cleaning, cleaned, finished } =
        sdkWithPendingTool()
      const controller = new AbortController()
      const releaseApprovals = vi.fn()
      const running = adapter.invoke(request, {
        signal: controller.signal,
        authorize: async () => ({ kind: 'approve-once' }),
        releaseApprovals,
      })
      const rejected = expect(running).rejects.toThrow('Stopped by the user')
      let settled = false
      let stopping: Promise<void> | undefined
      try {
        await started.promise
        if (method === 'signal') controller.abort()
        else stopping = method === 'abort' ? adapter.abort('conversation') : adapter.stop()
        const stopped = stopping ?? running.catch(() => {})
        void stopped.then(() => {
          settled = true
        })
        await cleaning.promise
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(releaseApprovals).toHaveBeenCalledOnce()
        expect(finished).not.toHaveBeenCalled()
        expect(settled).toBe(false)
        await expect(adapter.invoke(agentRequest())).rejects.toThrow(
          method === 'stop' ? 'shutting down' : 'conversation already',
        )
        await expect(adapter.invoke(agentRequest({ key: 'other' }))).rejects.toThrow(
          method === 'stop' ? 'shutting down' : 'Agent already',
        )
      } finally {
        cleaned.resolve()
        await stopping
        await rejected
        await client.close()
      }
      expect(finished).toHaveBeenCalledOnce()
      await expect(adapter.invoke(agentRequest({ key: 'other' }))).resolves.toHaveProperty(
        'content',
        'Final answer',
      )
    },
  )

  it.each(['success', 'failure'] as const)(
    'drains pending host handlers before releasing a terminal %s',
    async (outcome) => {
      const { adapter, request, client, started, cleaning, cleaned, streamEnded, finished } =
        sdkWithPendingTool(outcome)
      let settled = false
      const running = adapter.invoke(request, { authorize: async () => ({ kind: 'approve-once' }) })
      const result =
        outcome === 'success'
          ? expect(running).resolves.toHaveProperty('content', 'Final answer')
          : expect(running).rejects.toThrow('Turn limit')
      void running.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        },
      )
      try {
        await started.promise
        streamEnded.resolve()
        await cleaning.promise
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(finished).not.toHaveBeenCalled()
        expect(settled).toBe(false)
        await expect(adapter.invoke(agentRequest({ key: 'other' }))).rejects.toThrow(
          'Agent already',
        )
      } finally {
        cleaned.resolve()
        await result
        await client.close()
      }
      expect(finished).toHaveBeenCalledOnce()
      await expect(adapter.invoke(agentRequest({ key: 'other' }))).resolves.toHaveProperty(
        'content',
        'Final answer',
      )
    },
  )

  it('gates late tool callbacks as soon as the authoritative result arrives', async () => {
    const { adapter, query, close } = sdk()
    const client = new Client({ name: 'claude-terminal-test', version: '1.0.0' })
    const completed = deferred()
    const validated = deferred()
    const handler = vi.fn(async () => 'must not run')
    const authorize = vi.fn(async () => ({ kind: 'approve-once' as const }))
    let terminal = false
    query.mockImplementationOnce(({ options }) => ({
      close,
      async *[Symbol.asyncIterator]() {
        const bridge = options!.mcpServers!.cohort!
        if (bridge.type !== 'sdk') throw new Error('Expected the in-process cohort bridge.')
        const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
        await bridge.instance.connect(serverTransport)
        await client.connect(clientTransport)
        yield success()
        throw new Error('The terminal SDK result must not require further iteration.')
      },
    }))
    const running = adapter.invoke(
      agentRequest({
        tools: [{ name: 'mutate', handler }],
        access: { readOnly: false, scope: [], allowedHostTools: ['mutate'] },
      }),
      {
        authorize,
        onEvent: (event) => {
          if (event.type === 'message') {
            terminal = true
            completed.resolve()
          }
        },
        validateContext: async () => {
          if (terminal) await validated.promise
        },
      },
    )
    const result = expect(running).resolves.toHaveProperty('content', 'Final answer')
    try {
      await completed.promise
      expect((await client.callTool({ name: 'mutate', arguments: {} })).isError).toBe(true)
      expect(handler).not.toHaveBeenCalled()
      expect(authorize).not.toHaveBeenCalled()
    } finally {
      validated.resolve()
      await result
      await client.close()
    }
  })

  it('enforces both same-conversation and same-Agent concurrency', async () => {
    const gate = deferred()
    const { adapter, query, close } = sdk()
    query.mockImplementationOnce(() => ({
      close,
      async *[Symbol.asyncIterator]() {
        await gate.promise
        yield success()
      },
    }))
    const running = adapter.invoke(agentRequest())
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce())
    await expect(adapter.invoke(agentRequest())).rejects.toThrow('conversation already')
    await expect(adapter.invoke(agentRequest({ key: 'other' }))).rejects.toThrow('Agent already')
    gate.resolve()
    await running
    await expect(adapter.invoke(agentRequest())).resolves.toHaveProperty('content')
  })

  it.each(['initial', 'final'] as const)(
    'can stop while %s context validation is pending',
    async (phase) => {
      const gate = deferred()
      const { adapter, query } = sdk()
      const validateContext = vi.fn(async () => gate.promise)
      if (phase === 'final') validateContext.mockResolvedValueOnce(undefined)
      const running = adapter.invoke(agentRequest(), { validateContext })
      const rejected = expect(running).rejects.toThrow('Stopped by the user')
      await vi.waitFor(() =>
        expect(validateContext).toHaveBeenCalledTimes(phase === 'initial' ? 1 : 2),
      )
      await adapter.stop()
      await rejected
      expect(query).toHaveBeenCalledTimes(phase === 'initial' ? 0 : 1)
      gate.resolve()
    },
  )

  it('keeps simultaneous distinct Providers isolated without mutating process.env', async () => {
    const gate = deferred()
    const { adapter, query, close } = sdk()
    query.mockImplementation(() => ({
      close,
      async *[Symbol.asyncIterator]() {
        await gate.promise
        yield success()
      },
    }))
    const before = { ...process.env }
    const names = ['one', 'two']
    const running = names.map((name) => {
      const request = agentRequest({ key: name, prompt: name })
      request.agent.concurrencyKey = name
      request.agent.provider = { type: 'anthropic', baseUrl: `https://${name}.invalid` }
      request.agent.apiKey = `${name}-key`
      return adapter.invoke(request)
    })
    try {
      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(names.length))
      for (const name of names) {
        const call = query.mock.calls.find(([{ prompt }]) => prompt === name)?.[0]
        expect(call?.options?.env).toMatchObject({
          ANTHROPIC_API_KEY: `${name}-key`,
          ANTHROPIC_BASE_URL: `https://${name}.invalid`,
        })
      }
      expect(process.env).toEqual(before)
    } finally {
      gate.resolve()
      await Promise.all(running)
    }
  })

  it('surfaces cleanup failures and still releases invocation locks', async () => {
    const { adapter, close } = sdk()
    close.mockImplementationOnce(() => {
      throw new Error('CLI would not close')
    })
    await expect(adapter.invoke(agentRequest())).rejects.toThrow('CLI would not close')
    await expect(adapter.invoke(agentRequest())).resolves.toHaveProperty('content')
  })

  it('reports approval-release failures without leaving the SDK or invocation locks alive', async () => {
    const { adapter, close } = sdk()
    await expect(
      adapter.invoke(agentRequest(), {
        releaseApprovals: () => {
          throw new Error('Approval release failed')
        },
      }),
    ).rejects.toThrow('Approval release failed')
    expect(close).toHaveBeenCalledOnce()
    await expect(adapter.invoke(agentRequest())).resolves.toHaveProperty('content')
  })

  it('awaits stream.return() before removing the temporary config directory', async () => {
    const directory = await temporaryDirectory()
    const returnGate = deferred()
    const returnCalled = deferred()
    const order: string[] = []
    let configDir: string | undefined
    const close = vi.fn(() => {
      order.push('close')
    })
    const returnFn = vi.fn(async () => {
      order.push('return-start')
      returnCalled.resolve()
      await returnGate.promise
      order.push('return-end')
      return { done: true as const, value: undefined }
    })
    const query = vi.fn<ClaudeQueryFactory>(({ options }) => {
      configDir = options?.env?.CLAUDE_CONFIG_DIR
      return {
        close,
        return: returnFn,
        async *[Symbol.asyncIterator]() {
          yield success()
        },
      }
    })
    const adapter = new ClaudeAdapter(directory, { query, environment: () => ({ PATH: 'keep' }) })
    const request = agentRequest()
    request.agent.provider = { type: 'anthropic', baseUrl: 'https://custom.invalid' }
    request.agent.apiKey = 'selected-key'

    const running = adapter.invoke(request)
    await returnCalled.promise
    expect(close).toHaveBeenCalledOnce()
    expect(returnFn).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(configDir).toBeDefined()
    await expect(access(configDir!)).resolves.toBeUndefined()

    returnGate.resolve()
    await expect(running).resolves.toMatchObject({ content: 'Final answer' })
    await expect(access(configDir!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(order).toEqual(['close', 'return-start', 'return-end'])
  })

  it('does not falsely claim native login or a fabricated model list on connect', async () => {
    const { adapter, query } = sdk()
    expect(adapter.kind).toBe('claude-code')
    expect(await adapter.connect()).toMatchObject({ authenticated: false, models: [] })
    expect(query).not.toHaveBeenCalled()
  })
})
