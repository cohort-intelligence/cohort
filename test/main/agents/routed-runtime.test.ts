import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentRequest } from '../../support/agent-runtime'
import type { DirectModelProvider } from '../../../src/shared/model-provider'
import { RoutedAgentRuntime, type ProviderResolver } from '../../../src/main/agents/routed-runtime'
import type { AgentEvent, AgentResult } from '../../../src/main/agents/runtime/interfaces/events'
import type { AgentRuntime } from '../../../src/main/agents/runtime/interfaces/runtime'
import { temporaryDirectory } from '../../support/project'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolAgentRuntime } from '../../../src/main/tools/agent-runtime'
import { AgentResultCollector } from '../../../src/main/agents/runtime/result'
import { isToolResult } from '../../../src/main/tools/interfaces'
import { toolSessionId } from '../../../src/main/storage/paths'
import { AsyncLocalStorage } from 'node:async_hooks'

const result: AgentResult = { content: 'Done', messages: [], reasoning: [], warnings: [] }
function backend(): AgentRuntime {
  return {
    kind: 'test',
    connect: vi.fn(async () => ({
      status: 'ready' as const,
      authenticated: true,
      error: null,
      models: [],
    })),
    invoke: vi.fn<AgentRuntime['invoke']>(async () => result),
    abort: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }
}
function fixture() {
  const copilot = backend()
  const claude = backend()
  const codex = backend()
  const cursor = backend()
  const gemini = backend()
  const runtimes = { copilot, 'claude-code': claude, codex, gemini, cursor }
  const resolver: ProviderResolver = {
    resolve: vi.fn(async (provider) => {
      if (provider.type === 'profile') throw new Error('Unknown Provider profile.')
      return { provider }
    }),
  }
  return {
    copilot,
    claude,
    codex,
    gemini,
    cursor,
    runtimes,
    resolver,
    runtime: new RoutedAgentRuntime(runtimes, resolver),
  }
}
afterEach(() => vi.unstubAllEnvs())

describe('per-invocation Provider and Harness routing', () => {
  it('resets only cached native Copilot auth without stopping stateless or unrelated Harnesses', async () => {
    const f = fixture()
    f.copilot.resetAccount = vi.fn(async () => {})
    await f.runtime.resetAccount('copilot')
    await f.runtime.resetAccount('codex')
    await f.runtime.resetAccount('claude-code')
    expect(f.copilot.resetAccount).toHaveBeenCalledExactlyOnceWith('copilot')
    for (const runtime of [f.copilot, f.codex, f.claude])
      expect(runtime.stop).not.toHaveBeenCalled()
    await f.runtime.invoke(agentRequest())
    expect(f.copilot.invoke).toHaveBeenCalledOnce()
    await f.runtime.stop()
  })

  it('reports a runtime missing native credential reset instead of pretending to disconnect it', async () => {
    const f = fixture()
    await expect(f.runtime.resetAccount('copilot')).rejects.toThrow('cannot reset')
    await f.runtime.stop()
  })

  it('routes the built-in Gemini account through the shared tool runtime without inheriting API keys', async () => {
    const f = fixture()
    vi.stubEnv('GEMINI_API_KEY', 'unselected-test-key')
    const provider = { type: 'gemini' } as const
    const request = agentRequest({
      agent: { ...agentRequest().agent, provider, model: 'gemini-4-hydrogen' },
      tooling: { sessionId: 'gemini', enabled: false, settings: { builtins: [], permissions: {} } },
    })
    const tools = new ToolServices(await temporaryDirectory())
    const prepare = vi.spyOn(tools, 'prepare')
    const runtime = new RoutedAgentRuntime(
      f.runtimes,
      f.resolver,
      (routed) => new ToolAgentRuntime(routed, tools),
    )
    try {
      await runtime.invoke(request)
      expect(f.gemini.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: expect.objectContaining({ provider, apiKey: undefined, environment: undefined }),
          plugins: [],
        }),
        expect.anything(),
      )
      expect(prepare).toHaveBeenCalledOnce()
      expect(f.copilot.invoke).not.toHaveBeenCalled()
      expect(f.gemini.invoke).toHaveBeenCalledOnce()
    } finally {
      await runtime.stop()
    }
  })

  it.each([
    { provider: 'codex', harness: 'codex' },
    { provider: 'claude-code', harness: 'claude-code' },
  ] as const)(
    'keeps the $provider native account on its own Harness without ambient API credentials',
    async ({ provider, harness }) => {
      vi.stubEnv('OPENAI_API_KEY', 'unselected-openai-key')
      vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'unselected-anthropic-token')
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'unselected-oauth-token')
      const f = fixture()
      const request = agentRequest({
        agent: { ...agentRequest().agent, provider: { type: provider } },
      })
      const before = structuredClone(request)
      try {
        await f.runtime.invoke(request)
        const selected = harness === 'codex' ? f.codex : f.claude
        const other = harness === 'codex' ? f.claude : f.codex
        expect(selected.invoke).toHaveBeenCalledWith(
          expect.objectContaining({
            agent: expect.objectContaining({
              provider: { type: provider },
              apiKey: undefined,
            }),
          }),
          expect.any(Object),
        )
        expect(other.invoke).not.toHaveBeenCalled()
        expect(f.copilot.invoke).not.toHaveBeenCalled()
        expect(request).toEqual(before)
      } finally {
        await f.runtime.stop()
      }
    },
  )

  it.each(['codex', 'claude-code', 'copilot', 'gemini', 'cursor'] as const)(
    'dispatches and cancels only the selected %s adapter',
    async (type) => {
      const f = fixture()
      const selected = f.runtimes[type]
      vi.mocked(selected.invoke).mockImplementationOnce(async (_request, options) => {
        await new Promise<void>((resolve) =>
          options!.signal!.addEventListener('abort', () => resolve(), { once: true }),
        )
        return result
      })
      const request = agentRequest({ agent: { ...agentRequest().agent, provider: { type } } })
      const failed = expect(f.runtime.invoke(request)).rejects.toThrow('Stopped by the user')
      await vi.waitFor(() => expect(selected.invoke).toHaveBeenCalledOnce())
      await f.runtime.abort(request.key)
      await failed
      for (const adapter of Object.values(f.runtimes)) {
        expect(adapter.invoke).toHaveBeenCalledTimes(adapter === selected ? 1 : 0)
        expect(adapter.abort).toHaveBeenCalledTimes(adapter === selected ? 1 : 0)
      }
      await f.runtime.stop()
    },
  )

  it('routes a custom Cursor key without falling back when Cursor fails', async () => {
    const f = fixture()
    vi.mocked(f.resolver.resolve).mockResolvedValueOnce({
      provider: { type: 'cursor-api' },
      apiKey: 'fixture-cursor-key',
      id: 'custom',
    })
    vi.mocked(f.cursor.invoke).mockRejectedValueOnce(new Error('failed fixture-cursor-key'))
    const request = agentRequest({
      agent: { ...agentRequest().agent, provider: { type: 'profile', id: 'custom' } },
    })
    await expect(f.runtime.invoke(request)).rejects.toThrow('failed [redacted]')
    expect(f.cursor.invoke).toHaveBeenCalledOnce()
    for (const type of ['codex', 'claude-code', 'gemini', 'copilot'] as const) {
      expect(f.runtimes[type].invoke).not.toHaveBeenCalled()
      await f.runtime.invoke(agentRequest({ agent: { ...request.agent, provider: { type } } }))
      expect(f.runtimes[type].invoke).toHaveBeenCalledOnce()
    }
    await f.runtime.stop()
  })

  it('retains the Copilot connection catalog and legacy default routing', async () => {
    const f = fixture()
    await f.runtime.connect()
    await f.runtime.invoke(agentRequest())
    expect(f.copilot.connect).toHaveBeenCalledOnce()
    expect(f.claude.connect).not.toHaveBeenCalled()
    expect(f.copilot.invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({ provider: { type: 'copilot' } }),
      }),
      expect.any(Object),
    )
    expect(f.claude.invoke).not.toHaveBeenCalled()
    await f.runtime.stop()
    expect(f.copilot.stop).toHaveBeenCalledOnce()
    expect(f.claude.stop).toHaveBeenCalledOnce()
  })

  it('routes simultaneous Agents on two custom connections alongside the official account', async () => {
    const f = fixture()
    const provider: DirectModelProvider = {
      type: 'anthropic',
      baseUrl: 'https://models.example.invalid',
    }
    vi.mocked(f.resolver.resolve).mockImplementation(async (reference) =>
      reference.type === 'profile'
        ? {
            id: reference.id,
            provider,
            environment: { ANTHROPIC_API_KEY: `fixture-${reference.id}-key` },
            apiKey: `fixture-${reference.id}-key`,
          }
        : { provider: reference },
    )
    const first = agentRequest({
      agent: {
        id: 'first',
        concurrencyKey: 'project:first',
        model: 'vendor-model',
        provider: { type: 'profile', id: 'first' },
      },
    })
    const second = agentRequest({
      key: 'second',
      agent: {
        id: 'second',
        concurrencyKey: 'project:second',
        model: 'vendor-model',
        provider: { type: 'profile', id: 'second' },
      },
    })
    const official = agentRequest({
      key: 'official',
      agent: {
        id: 'official',
        concurrencyKey: 'project:official',
        model: 'native',
        provider: { type: 'claude-code' },
      },
    })
    const original = JSON.stringify([first, second, official, process.env.ANTHROPIC_API_KEY])
    await Promise.all([
      f.runtime.invoke(first),
      f.runtime.invoke(second),
      f.runtime.invoke(official),
    ])
    const requests = new Map(
      vi.mocked(f.claude.invoke).mock.calls.map(([request]) => [request.agent.id, request.agent]),
    )
    expect(requests.get('first')?.environment).toEqual({ ANTHROPIC_API_KEY: 'fixture-first-key' })
    expect(requests.get('second')?.environment).toEqual({ ANTHROPIC_API_KEY: 'fixture-second-key' })
    expect(requests.get('official')?.environment).toBeUndefined()
    expect(f.copilot.invoke).not.toHaveBeenCalled()
    expect(JSON.stringify([first, second, official, process.env.ANTHROPIC_API_KEY])).toBe(original)
  })

  it('starts a new native session generation when returning to a previously used connection', async () => {
    const f = fixture()
    const request = agentRequest()
    await f.runtime.invoke(request)
    await f.runtime.invoke({
      ...request,
      agent: { ...request.agent, provider: { type: 'claude-code' } },
    })
    await f.runtime.invoke(request)
    const calls = vi.mocked(f.copilot.invoke).mock.calls
    expect(calls[0]![0].sessionContext).not.toBe(calls[1]![0].sessionContext)
  })

  it('redacts resolved credentials from events, results and SDK errors', async () => {
    const f = fixture()
    vi.mocked(f.resolver.resolve).mockResolvedValue({
      provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
      apiKey: 'fixture-secret',
    })
    vi.mocked(f.claude.invoke).mockImplementation(async (_request, options) => {
      options?.onEvent?.({ type: 'error', message: 'Rejected fixture-secret' })
      options?.onEvent?.({
        type: 'activity',
        id: 'request',
        label: 'Request',
        detail: 'fixture-secret',
        toolArguments: 'Argument: fixture-secret',
        toolResult: 'Result: fixture-secret',
        status: 'failed',
      })
      return {
        ...result,
        content: 'fixture-secret',
        warnings: [{ pluginId: 'sdk', message: 'fixture-secret' }],
      }
    })
    const events: AgentEvent[] = []
    const output = await f.runtime.invoke(agentRequest(), {
      onEvent: (event) => events.push(event),
    })
    expect(JSON.stringify([output, events])).not.toContain('fixture-secret')
    expect(output.content).toBe('[redacted]')
    vi.mocked(f.claude.invoke).mockRejectedValue(new Error('Rejected fixture-secret'))
    await expect(f.runtime.invoke(agentRequest())).rejects.toThrow('Rejected [redacted]')
  })

  it('does not redact short non-credential tuning values while still redacting provider secrets', async () => {
    const f = fixture()
    vi.mocked(f.resolver.resolve).mockResolvedValue({
      provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
      apiKey: 'fixture-secret',
      environment: {
        CLAUDE_CODE_MAX_RETRIES: '3',
        API_TIMEOUT_MS: '30000',
        FEATURE_FLAG: 'true',
        MY_TOKEN: 'abcd',
        CUSTOM_HINT: 'synthetic-extra-value',
      },
    })
    vi.mocked(f.claude.invoke).mockImplementation(async (_request, options) => {
      options?.onEvent?.({
        type: 'delta',
        id: 'reply',
        content: 'Step 3 completed in 30000ms (true) with abcd and synthetic-extra-value',
      })
      return {
        ...result,
        content:
          'Step 3 completed in 30000ms (true): fixture-secret / abcd / synthetic-extra-value',
      }
    })
    const events: AgentEvent[] = []
    const output = await f.runtime.invoke(agentRequest(), {
      onEvent: (event) => events.push(event),
    })
    expect(output.content).toBe(
      'Step 3 completed in 30000ms (true): [redacted] / [redacted] / [redacted]',
    )
    const collected = new AgentResultCollector()
    for (const event of events) collected.event(event)
    expect(collected.result().content).toBe(
      'Step 3 completed in 30000ms (true) with [redacted] and [redacted]',
    )

    vi.mocked(f.claude.invoke).mockRejectedValue(
      new Error('Attempt 3 timed out after 30000ms for abcd and synthetic-extra-value'),
    )
    await expect(f.runtime.invoke(agentRequest())).rejects.toThrow(
      'Attempt 3 timed out after 30000ms for [redacted] and [redacted]',
    )
  })

  it.each(['success', 'failure', 'cancel'] as const)(
    'redacts interleaved streaming chunks and flushes safe partial output on %s',
    async (outcome) => {
      const f = fixture()
      const key = 'synthetic-fragmented-key'
      vi.mocked(f.resolver.resolve).mockResolvedValue({
        provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
        apiKey: key,
      })
      const controller = new AbortController()
      const outsideInvocation = AsyncLocalStorage.snapshot()
      vi.mocked(f.claude.invoke).mockImplementation(async (_request, options) =>
        outsideInvocation(async () => {
          options?.onEvent?.({ type: 'delta', id: 'text', content: `Before ${key.slice(0, 9)}` })
          options?.onEvent?.({
            type: 'reasoning_delta',
            id: 'thought',
            content: `Thinking ${key.slice(0, 4)}`,
          })
          options?.onEvent?.({ type: 'delta', id: 'text', content: `${key.slice(9)} after.` })
          options?.onEvent?.({
            type: 'reasoning_delta',
            id: 'thought',
            content: `${key.slice(4)} done.`,
          })
          if (outcome === 'failure') throw new Error(`Rejected ${key}`)
          if (outcome === 'cancel') controller.abort()
          return result
        }),
      )
      const events: AgentEvent[] = []
      const pending = f.runtime.invoke(agentRequest(), {
        signal: controller.signal,
        onEvent: (event) => events.push(event),
      })
      if (outcome === 'success') await pending
      else await expect(pending).rejects.toThrow(outcome === 'failure' ? '[redacted]' : 'Stopped')
      expect(JSON.stringify(events)).not.toContain(key)
      const collected = new AgentResultCollector()
      for (const event of events) collected.event(event)
      expect(collected.result()).toMatchObject({
        content: 'Before [redacted] after.',
        reasoning: [{ id: 'thought', content: 'Thinking [redacted] done.' }],
      })
    },
  )

  it('redacts selected credentials from managed activities, approvals and paged tool diagnostics', async () => {
    const f = fixture()
    const directory = await temporaryDirectory()
    const services = new ToolServices(directory)
    const stopped = vi.spyOn(services, 'stop')
    const runtime = new RoutedAgentRuntime(
      f.runtimes,
      f.resolver,
      (backend) => new ToolAgentRuntime(backend, services),
    )
    const key = 'synthetic-managed-profile-key'
    const sessionId = toolSessionId('project', 'conversation')
    vi.mocked(f.resolver.resolve).mockResolvedValue({
      provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
      apiKey: key,
    })
    const events: AgentEvent[] = []
    const ask = vi.fn(async () => ({ approved: true, answer: '' }))
    const outsideInvocation = AsyncLocalStorage.snapshot()
    vi.mocked(f.claude.invoke).mockImplementation(async (request) => {
      const diagnostic = request.tools.find((tool) => tool.name === 'diagnostic')!
      const output = await outsideInvocation(() =>
        diagnostic.handler!(
          { credential: key },
          {
            sessionId: 'native',
            toolCallId: 'call',
            toolName: 'diagnostic',
            arguments: {},
          },
        ),
      )
      if (!isToolResult(output) || !output.page) throw new Error('Expected paged diagnostic.')
      expect(JSON.stringify(output)).not.toContain(key)
      const page = await services.results.page(sessionId, output.page.resultId, 1)
      expect(JSON.stringify(page)).not.toContain(key)
      expect(JSON.stringify(page)).toContain('[redacted]')
      return result
    })
    try {
      await runtime.invoke(
        agentRequest({
          directory,
          tools: [
            {
              name: 'diagnostic',
              handler: async () => {
                throw new Error(`${key}: ${'x'.repeat(14_000)}`)
              },
            },
          ],
          access: { readOnly: true, scope: [], allowedHostTools: ['diagnostic'] },
          tooling: {
            sessionId,
            enabled: true,
            settings: { builtins: [], permissions: { 'app/diagnostic': 'ask' } },
          },
        }),
        { ask, onEvent: (event) => events.push(event) },
      )
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'activity',
          status: 'running',
          toolArguments: expect.stringContaining('[redacted]'),
        }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'activity',
          status: 'failed',
          toolResult: expect.stringContaining('[redacted]'),
        }),
      )
      expect(JSON.stringify(events)).not.toContain(key)
      expect(ask).toHaveBeenCalledOnce()
      expect(JSON.stringify(ask.mock.calls)).not.toContain(key)
    } finally {
      await runtime.stop()
    }
    expect(stopped).toHaveBeenCalledOnce()
  })

  it.each([
    { action: 'abort', settlement: 'resolve' },
    { action: 'abort', settlement: 'reject' },
    { action: 'stop', settlement: 'resolve' },
    { action: 'stop', settlement: 'reject' },
    { action: 'signal', settlement: 'resolve' },
    { action: 'signal', settlement: 'reject' },
  ] as const)(
    'settles $action before stalled resolution completes and ignores its late $settlement',
    async ({ action, settlement }) => {
      const f = fixture()
      let resolve!: (value: Awaited<ReturnType<ProviderResolver['resolve']>>) => void
      let reject!: (error: Error) => void
      vi.mocked(f.resolver.resolve).mockReturnValueOnce(
        new Promise((done, fail) => {
          resolve = done
          reject = fail
        }),
      )
      const release = vi.fn()
      const controller = new AbortController()
      const pending = f.runtime.invoke(agentRequest(), {
        signal: controller.signal,
        releaseApprovals: release,
      })
      const interrupted = expect(pending).rejects.toThrow('Stopped by the user.')
      await vi.waitFor(() => expect(f.resolver.resolve).toHaveBeenCalledOnce())
      let cancelling: Promise<void>
      if (action === 'abort') cancelling = f.runtime.abort('conversation')
      else if (action === 'stop') cancelling = f.runtime.stop()
      else {
        controller.abort()
        cancelling = Promise.resolve()
      }
      const finished = vi.fn()
      const completion = Promise.all([interrupted, cancelling]).then(finished)
      try {
        await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce())
        expect(f.copilot.invoke).not.toHaveBeenCalled()
        expect(f.claude.invoke).not.toHaveBeenCalled()
        expect(release).toHaveBeenCalled()
        if (action === 'stop') {
          expect(f.copilot.stop).toHaveBeenCalledOnce()
          expect(f.claude.stop).toHaveBeenCalledOnce()
        }
        await f.runtime.invoke(agentRequest())
        expect(f.copilot.invoke).toHaveBeenCalledOnce()
      } finally {
        if (settlement === 'resolve') resolve({ provider: { type: 'copilot' } })
        else reject(new Error('Late registry failure'))
        await completion
        await f.runtime.stop()
      }
      expect(f.copilot.invoke).toHaveBeenCalledOnce()
    },
  )

  it('keeps Agent ownership exclusive even when another call selects a different Harness', async () => {
    const f = fixture()
    let finish!: (value: AgentResult) => void
    vi.mocked(f.copilot.invoke).mockImplementation(
      async (_request, options) =>
        new Promise((resolve) => {
          finish = resolve
          options?.signal?.addEventListener('abort', () => resolve(result), { once: true })
        }),
    )
    const pending = f.runtime.invoke(agentRequest())
    await vi.waitFor(() => expect(f.copilot.invoke).toHaveBeenCalledOnce())
    await expect(
      f.runtime.invoke(
        agentRequest({
          key: 'another',
          agent: {
            ...agentRequest().agent,
            provider: { type: 'claude-code' },
          },
        }),
      ),
    ).rejects.toThrow('Agent already')
    finish(result)
    await pending
    await f.runtime.stop()
    expect(f.claude.invoke).not.toHaveBeenCalled()
  })

  it('targets cancellation to its Harness and waits for all Harnesses on shutdown', async () => {
    const f = fixture()
    const pendingTurn: AgentRuntime['invoke'] = async (_request, options) =>
      new Promise((resolve) =>
        options?.signal?.addEventListener('abort', () => resolve(result), { once: true }),
      )
    vi.mocked(f.copilot.invoke).mockImplementation(pendingTurn)
    vi.mocked(f.claude.invoke).mockImplementation(pendingTurn)
    vi.mocked(f.codex.invoke).mockImplementation(pendingTurn)
    const first = f.runtime.invoke(agentRequest())
    const second = f.runtime.invoke(
      agentRequest({
        key: 'second',
        agent: {
          id: 'second',
          concurrencyKey: 'project:second',
          model: 'claude-test',
          provider: { type: 'claude-code' },
        },
      }),
    )
    const third = f.runtime.invoke(
      agentRequest({
        key: 'third',
        agent: {
          id: 'third',
          concurrencyKey: 'project:third',
          model: 'gpt-5.3-codex',
          provider: { type: 'codex' },
        },
      }),
    )
    const firstRejected = expect(first).rejects.toThrow()
    const secondRejected = expect(second).rejects.toThrow()
    const thirdRejected = expect(third).rejects.toThrow()
    await vi.waitFor(() => expect(f.claude.invoke).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(f.codex.invoke).toHaveBeenCalledOnce())
    await f.runtime.abort('conversation')
    await firstRejected
    expect(f.copilot.abort).toHaveBeenCalledWith('conversation')
    expect(f.claude.abort).not.toHaveBeenCalled()
    expect(f.codex.abort).not.toHaveBeenCalled()
    await f.runtime.stop()
    await secondRejected
    await thirdRejected
    expect(f.claude.abort).toHaveBeenCalledWith('second')
    expect(f.codex.abort).toHaveBeenCalledWith('third')
    expect(f.copilot.stop).toHaveBeenCalledOnce()
    expect(f.claude.stop).toHaveBeenCalledOnce()
    expect(f.codex.stop).toHaveBeenCalledOnce()
  })

  it.each(['abort', 'stop'] as const)(
    'redacts lifecycle diagnostics during %s without swallowing cancellation failures',
    async (operation) => {
      const f = fixture()
      const key = 'synthetic-lifecycle-key'
      vi.mocked(f.resolver.resolve).mockResolvedValue({
        provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
        apiKey: key,
      })
      vi.mocked(f.claude.invoke).mockImplementation(
        async (_request, options) =>
          new Promise((resolve) => {
            options?.signal?.addEventListener('abort', () => resolve(result), { once: true })
          }),
      )
      vi.mocked(f.claude.abort).mockRejectedValue(new Error(`Abort rejected ${key}`))
      vi.mocked(f.claude.stop).mockRejectedValue(new Error(`Shutdown rejected ${key}`))
      const pending = f.runtime.invoke(agentRequest())
      const interrupted = expect(pending).rejects.toThrow('Stopped')
      await vi.waitFor(() => expect(f.claude.invoke).toHaveBeenCalledOnce())
      const failed = operation === 'abort' ? f.runtime.abort('conversation') : f.runtime.stop()
      await expect(failed).rejects.toThrow('Abort rejected [redacted]')
      await interrupted
      if (operation === 'stop') await expect(failed).rejects.not.toThrow(key)
    },
  )

  it('redacts cached-session shutdown diagnostics after invocation completion and credential rotation', async () => {
    const f = fixture()
    const firstKey = 'synthetic-retired-key'
    const secondKey = 'synthetic-current-key'
    for (const key of [firstKey, secondKey]) {
      vi.mocked(f.resolver.resolve).mockResolvedValueOnce({
        provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
        apiKey: key,
      })
      await f.runtime.invoke(agentRequest())
    }
    vi.mocked(f.claude.stop).mockRejectedValue(
      new Error(`Shutdown rejected ${firstKey} and ${secondKey}`),
    )
    await expect(f.runtime.stop()).rejects.toThrow('Shutdown rejected [redacted] and [redacted]')
  })
})
