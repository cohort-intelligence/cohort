import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CodexAdapter } from '../../../../../src/main/agents/adapters/codex/adapter'
import { RoutedAgentRuntime } from '../../../../../src/main/agents/routed-runtime'
import type {
  AgentRuntime,
  AgentRunOptions,
} from '../../../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import { ToolAgentRuntime } from '../../../../../src/main/tools/agent-runtime'
import { ToolServices } from '../../../../../src/main/tools/services'
import { toolSessionId } from '../../../../../src/main/storage/paths'
import { fixtureTool } from '../../../tools/test-support'
import { temporaryDirectory } from '../../../../support/project'
import { codexRequest, deferred, fakeCodex } from './test-support'

async function fixture(key?: string, onTurn?: (session: ReturnType<typeof fakeCodex>) => void) {
  const root = await temporaryDirectory()
  const managed = fixtureTool({ defaultPermission: 'ask' })
  const pluginClose = vi.fn(async () => {})
  const tools = new ToolServices(root, {
    connect: () => ({ discover: async () => [managed], close: pluginClose }),
  })
  const sessions: ReturnType<typeof fakeCodex>[] = []
  const adapter = new CodexAdapter(root, {
    client: () => {
      const session = fakeCodex(false)
      const original = session.request.getMockImplementation()!
      session.request.mockImplementation(async (method, params) => {
        const result = await original(method, params)
        if (method === 'turn/start') {
          if (onTurn) onTurn(session)
          else session.tool('call', 'cohort_fixture_lookup', key ? { credential: key } : {})
        }
        return result
      })
      session.respond.mockImplementation(async () => {
        session.finish('completed', null, key ? `Final ${key}` : 'Final answer')
      })
      sessions.push(session)
      return session
    },
  })
  const other: AgentRuntime = {
    kind: 'unused',
    connect: vi.fn(),
    invoke: vi.fn(async () => {
      throw new Error('A prompt was routed to another service.')
    }),
    abort: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }
  const connection = { type: 'profile', id: 'local-responses' } as const
  const definition = {
    type: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    wireApi: 'responses',
    ...(key ? { apiKeyEnv: 'TEST_CODEX_KEY' } : {}),
  } as const
  const runtime = new RoutedAgentRuntime(
    { copilot: other, 'claude-code': other, codex: adapter, gemini: other, cursor: other },
    {
      resolve: async (provider) => {
        if (provider.type !== 'profile' || provider.id !== connection.id)
          throw new Error('Provider connection no longer exists.')
        return {
          id: provider.id,
          provider: definition,
          apiKey: key,
          environment: key ? { TEST_CODEX_KEY: key } : undefined,
        }
      },
    },
    (backend) => new ToolAgentRuntime(backend, tools),
  )
  const request = codexRequest({
    directory: root,
    agent: { ...codexRequest().agent, provider: connection },
    access: { readOnly: false, scope: [], allowedHostTools: [] },
    plugins: [
      {
        id: 'fixture',
        name: 'Fixture',
        type: 'mcp',
        enabled: true,
        transport: 'http',
        url: 'https://fixture.invalid/mcp',
        command: '',
        args: [],
        environment: [],
      },
    ],
    tooling: {
      sessionId: toolSessionId('project', 'discussion'),
      projectId: 'project',
      enabled: true,
      settings: { builtins: [], permissions: {} },
    },
  })
  return { runtime, other, adapter, tools, managed, request, sessions, pluginClose }
}

describe('Codex routing and Cohort tool policy integration', () => {
  it('loads an assigned Skill through the Codex dynamic tool bridge without native discovery', async () => {
    const f = await fixture(undefined, (session) =>
      session.tool('skill', 'cohort_read_skill', { skillId: 'review', path: 'SKILL.md' }),
    )
    const instructions = 'Use the purple review checklist.'
    await writeFile(
      join(f.request.directory, 'SKILL.md'),
      `---\nname: review\ndescription: Review checklist\n---\n${instructions}`,
    )
    f.request.plugins.push({
      id: 'review',
      type: 'skill',
      name: 'Review',
      directory: f.request.directory,
      enabled: true,
    })
    try {
      await f.runtime.invoke(f.request)
      const session = f.sessions[0]!
      const thread = session.request.mock.calls.find(([method]) => method === 'thread/start')![1]
      expect(thread).toMatchObject({
        baseInstructions: expect.stringContaining('Review checklist'),
        selectedCapabilityRoots: [],
        dynamicTools: expect.arrayContaining([
          expect.objectContaining({ name: 'cohort_read_skill' }),
        ]),
      })
      expect(JSON.stringify(thread)).not.toContain(instructions)
      expect(session.respond).toHaveBeenCalledWith('request:skill', {
        success: true,
        contentItems: [{ type: 'inputText', text: expect.stringContaining(instructions) }],
      })
      expect(f.managed.handler).not.toHaveBeenCalled()
    } finally {
      await f.runtime.stop()
    }
  })

  it.each(['ask', 'ask_once', 'deny', 'allow_all'] as const)(
    'enforces %s through the shared ToolRuntime rather than native permissions',
    async (policy) => {
      const f = await fixture()
      const ask = vi.fn<NonNullable<AgentRunOptions['ask']>>(async () => ({
        approved: true,
        answer: '',
      }))
      f.request.tooling!.settings.permissions[f.managed.id] =
        policy === 'allow_all' ? 'ask' : policy
      if (policy === 'allow_all')
        await f.tools.grants.setMode(f.request.tooling!.sessionId, 'allow_all')
      try {
        await f.runtime.invoke(f.request, { ask })
        if (policy === 'ask_once') await f.runtime.invoke(f.request, { ask })
        expect(f.managed.handler).toHaveBeenCalledTimes(
          policy === 'deny' ? 0 : policy === 'ask_once' ? 2 : 1,
        )
        expect(ask).toHaveBeenCalledTimes(policy === 'ask' || policy === 'ask_once' ? 1 : 0)
        const thread = f.sessions[0]!.request.mock.calls.find(
          ([method]) => method === 'thread/start',
        )![1]
        const specs = z
          .object({ dynamicTools: z.array(z.object({ name: z.string() })) })
          .parse(thread).dynamicTools
        expect(specs.some((tool) => tool.name === 'cohort_fixture_lookup')).toBe(policy !== 'deny')
        expect(f.other.invoke).not.toHaveBeenCalled()
        expect(f.pluginClose).toHaveBeenCalledTimes(policy === 'ask_once' ? 2 : 1)
      } finally {
        await f.runtime.stop()
      }
    },
  )

  it.each(['read-only', 'Agent-disabled', 'no-approval-handler'] as const)(
    'cannot execute MCP operations under %s',
    async (mode) => {
      const f = await fixture()
      if (mode === 'read-only') {
        f.request.access.readOnly = true
        f.managed.defaultPermission = 'auto'
        f.managed.id = 'plugin_fixture/lookup'
      }
      if (mode === 'Agent-disabled') f.request.tooling!.disabled = [f.managed.id]
      const events: AgentEvent[] = []
      try {
        await f.runtime.invoke(f.request, { onEvent: (event) => events.push(event) })
        expect(f.managed.handler).not.toHaveBeenCalled()
        expect(events).toContainEqual(
          expect.objectContaining({ type: 'activity', status: 'denied' }),
        )
      } finally {
        await f.runtime.stop()
      }
    },
  )

  it('redacts selected credentials from Codex results, activities, approvals and managed tool output', async () => {
    const key = 'selected-codex-fixture-key'
    const f = await fixture(key)
    f.managed.parameters = {
      type: 'object',
      properties: { credential: { type: 'string' } },
      required: ['credential'],
    }
    f.managed.handler = vi.fn(async () => ({ secret: key }))
    const events: AgentEvent[] = []
    const prompts: unknown[] = []
    try {
      const result = await f.runtime.invoke(f.request, {
        onEvent: (event) => events.push(event),
        ask: async (prompt) => {
          prompts.push(prompt)
          return { approved: true, answer: '' }
        },
      })
      expect(result.content).toBe('Final [redacted]')
      expect(JSON.stringify(events)).not.toContain(key)
      expect(JSON.stringify(prompts)).not.toContain(key)
      expect(JSON.stringify(f.sessions[0]!.respond.mock.calls)).not.toContain(key)
      expect(f.managed.handler).toHaveBeenCalledOnce()
    } finally {
      await f.runtime.stop()
    }
  })

  it('cancels a pending Manual approval and cannot execute a late-approved call', async () => {
    const f = await fixture()
    const entered = deferred()
    const released = deferred()
    const controller = new AbortController()
    const run = f.runtime.invoke(f.request, {
      signal: controller.signal,
      ask: async () => {
        entered.resolve()
        await released.promise
        return { approved: true, answer: '' }
      },
      releaseApprovals: () => released.resolve(),
    })
    const stopped = expect(run).rejects.toThrow('Stopped')
    await entered.promise
    controller.abort()
    await f.runtime.abort(f.request.key)
    await stopped
    expect(f.managed.handler).not.toHaveBeenCalled()
    expect(f.pluginClose).toHaveBeenCalledOnce()
    await f.runtime.stop()
  })

  it('reports missing connections before any Codex client or fallback service starts', async () => {
    const f = await fixture()
    f.request.agent.provider = { type: 'profile', id: 'missing' }
    try {
      await expect(f.runtime.invoke(f.request)).rejects.toThrow(
        'Provider connection no longer exists',
      )
      expect(f.sessions).toEqual([])
      expect(f.other.invoke).not.toHaveBeenCalled()
    } finally {
      await f.runtime.stop()
    }
  })
})
