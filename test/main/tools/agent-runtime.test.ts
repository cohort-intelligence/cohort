import { link, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { InterruptedRun } from '../../../src/main/agents/runtime/errors'
import type {
  AgentRequest,
  AgentRunOptions,
  AgentRuntime,
} from '../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentResult } from '../../../src/main/agents/runtime/interfaces/events'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolAgentRuntime } from '../../../src/main/tools/agent-runtime'
import { SKILL_TOOL_ID } from '../../../src/main/tools/skills'
import { toolSessionId } from '../../../src/main/storage/paths'
import { fixtureTool, invocation } from './test-support'

const result: AgentResult = {
  content: 'answer',
  messages: [{ id: 'reply', content: 'answer' }],
  reasoning: [],
  warnings: [],
}
async function setup() {
  const root = await temporaryDirectory()
  const backend: AgentRuntime = {
    kind: 'fixture',
    connect: vi.fn(),
    invoke: vi.fn(async () => result),
    abort: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }
  const close = vi.fn(async () => {})
  const managed = fixtureTool({ defaultPermission: 'ask_once' })
  const services = new ToolServices(root, {
    connect: () => ({ discover: async () => [managed], close }),
  })
  const runtime = new ToolAgentRuntime(backend, services)
  const request: AgentRequest = {
    key: 'native-conversation',
    agent: { id: 'member', concurrencyKey: 'member-key', model: null },
    directory: root,
    systemPrompt: 'Fixture',
    prompt: 'hello',
    history: '',
    sessionContext: 'context',
    plugins: [
      {
        id: 'fixture',
        type: 'mcp',
        name: 'Fixture',
        enabled: true,
        transport: 'http',
        url: 'https://example.invalid/mcp',
        command: '',
        args: [],
        environment: [],
      },
    ],
    tools: [
      { name: 'allowed', handler: async () => 'business tool' },
      { name: 'not_allowed', handler: async () => 'not allowed' },
    ],
    access: { readOnly: false, scope: [], allowedHostTools: ['allowed'] },
    tooling: {
      sessionId: toolSessionId('project', 'application-conversation'),
      settings: { builtins: [], permissions: {} },
      enabled: true,
    },
  }
  return { runtime, backend, services, managed, close, request }
}

describe('SDK-neutral managed tool runtime', () => {
  it('drains a dispatched MCP call but rejects a second call and closes before the turn ends', async () => {
    const { runtime, backend, services, managed, request, close } = await setup()
    let removed = false
    vi.spyOn(services, 'pluginCheck').mockReturnValue(() => (removed ? 'removed' : undefined))
    let finish!: (value: string) => void
    const work = new Promise<string>((resolve) => {
      finish = resolve
    })
    managed.defaultPermission = 'auto'
    managed.execute = vi.fn(() => work)
    vi.mocked(backend.invoke).mockImplementationOnce(async ({ tools }) => {
      const call = tools.find((tool) => tool.name === 'fixture_lookup')!.handler!
      const pending = call({}, invocation())
      try {
        await vi.waitFor(() => expect(managed.execute).toHaveBeenCalledOnce())
        removed = true
        services.pluginAccess.changed()
        expect(await call({}, invocation())).toMatchObject({
          structuredContent: { code: 'TOOL_REMOVED' },
        })
        expect(close).not.toHaveBeenCalled()
      } finally {
        finish('Created')
      }
      expect(await pending).toMatchObject({ status: 'success' })
      expect(close).toHaveBeenCalledTimes(1)
      return result
    })
    try {
      await runtime.invoke(request)
    } finally {
      await runtime.stop()
    }
    expect(managed.execute).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('refuses stale MCP calls before and after approval, even if re-enabled, without invoking the server', async () => {
    const { runtime, backend, services, managed, request } = await setup()
    managed.id = 'plugin_abc/create_pull_request'
    request.plugins[0]!.name = 'GitHub'
    let block: 'disabled' | 'removed' | 'unassigned' | undefined
    vi.spyOn(services, 'pluginCheck').mockReturnValue(() => block)
    const ask = vi.fn(async () => {
      block = 'disabled'
      services.pluginAccess.changed()
      return { approved: true, answer: '' }
    })
    vi.mocked(backend.invoke).mockImplementationOnce(async ({ tools }) => {
      const call = tools.find((tool) => tool.name === 'fixture_lookup')!.handler!
      const denial = await call({}, invocation())
      expect(denial).toMatchObject({
        status: 'denied',
        structuredContent: {
          code: 'TOOL_DISABLED',
          reason: expect.stringMatching(/create_pull_request.*GitHub.*disabled/),
          executed: false,
          retryable: false,
        },
      })
      expect(JSON.stringify(denial)).not.toContain('plugin_abc')
      block = undefined
      expect(await call({}, invocation())).toMatchObject({
        structuredContent: { code: 'TOOL_CHANGED' },
      })
      block = 'unassigned'
      expect(await call({}, invocation())).toMatchObject({
        structuredContent: { code: 'TOOL_UNASSIGNED' },
      })
      block = 'removed'
      expect(await call({}, invocation())).toMatchObject({
        structuredContent: { code: 'TOOL_REMOVED' },
      })
      return result
    })
    try {
      await runtime.invoke(request, { ask })
      expect(ask).toHaveBeenCalledTimes(1)
      expect(managed.handler).not.toHaveBeenCalled()
      await runtime.invoke(request)
      expect(
        vi.mocked(backend.invoke).mock.calls[1]![0].tools.map(({ name }) => name),
      ).not.toContain('fixture_lookup')
    } finally {
      await runtime.stop()
    }
  })

  it('routes workspace Skills through a live guard even on Copilot and denies reads after deletion', async () => {
    const { runtime, backend, services, request } = await setup()
    const skill = join(request.directory, 'review')
    await mkdir(skill)
    await writeFile(
      join(skill, 'SKILL.md'),
      '---\nname: review\ndescription: Reviews\n---\nPrivate text',
    )
    request.plugins = [
      { id: 'review', name: 'Review', type: 'skill', enabled: true, directory: skill },
    ]
    let block: 'disabled' | 'removed' | undefined
    vi.spyOn(services, 'pluginCheck').mockReturnValue(() => block)
    vi.mocked(backend.invoke).mockImplementationOnce(async ({ plugins, tools }) => {
      expect(plugins).toEqual([])
      const read = tools.find(({ name }) => name === 'read_skill')!.handler!
      const args = { skillId: 'review', path: 'SKILL.md' }
      expect(await read(args, invocation())).toHaveProperty('status', 'success')
      block = 'disabled'
      expect(await read(args, invocation())).toMatchObject({
        structuredContent: { code: 'SKILL_DISABLED' },
      })
      block = 'removed'
      expect(await read(args, invocation())).toMatchObject({
        structuredContent: { code: 'SKILL_REMOVED', reason: expect.stringContaining('Review') },
      })
      return result
    })
    try {
      await runtime.invoke(request)
    } finally {
      await runtime.stop()
    }
  })

  it('confines Skill resources to assigned directories and keeps execution under the tool policy', async () => {
    const { runtime, backend, request } = await setup()
    const skill = join(request.directory, 'skill')
    const outside = join(request.directory, 'outside')
    await mkdir(join(skill, 'references'), { recursive: true })
    await mkdir(outside)
    await writeFile(join(outside, 'private.md'), 'PRIVATE-UNASSIGNED-SKILL-RESOURCE')
    await writeFile(
      join(skill, 'SKILL.md'),
      '---\nname: review\ndescription: Reviews\n---\nRead the guide.',
    )
    await writeFile(join(skill, 'references', 'guide.md'), 'Review guide')
    await symlink(outside, join(skill, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    await link(join(outside, 'private.md'), join(skill, 'linked.md'))
    request.agent.provider = { type: 'codex' }
    request.plugins.push({
      id: 'review',
      name: 'Review',
      type: 'skill',
      enabled: true,
      directory: skill,
    })
    const ask = vi.fn(async () => ({ approved: false, answer: '' }))
    vi.mocked(backend.invoke).mockImplementationOnce(async ({ tools, plugins, systemPrompt }) => {
      expect(plugins).toEqual([])
      expect(systemPrompt).toContain('Reviews')
      expect(systemPrompt).not.toContain(skill)
      const read = tools.find((tool) => tool.name === 'read_skill')!.handler!
      expect(
        await read({ skillId: 'review', path: 'references/guide.md' }, invocation()),
      ).toMatchObject({
        status: 'success',
        content: [{ type: 'text', text: 'Review guide' }],
      })
      for (const [skillId, path] of [
        ['unassigned', 'SKILL.md'],
        ['review', '../outside/private.md'],
        ['review', 'escape/private.md'],
        ['review', 'linked.md'],
      ] as const) {
        const value = await read({ skillId, path }, invocation())
        expect(value).toHaveProperty('status', 'error')
        expect(JSON.stringify(value)).not.toContain('PRIVATE-UNASSIGNED-SKILL-RESOURCE')
      }
      expect(
        await tools.find((tool) => tool.name === 'fixture_lookup')!.handler!({}, invocation()),
      ).toHaveProperty('status', 'denied')
      return result
    })
    try {
      await runtime.invoke(request, { ask })
      expect(ask).toHaveBeenCalledTimes(1)
      request.tooling!.settings.permissions[SKILL_TOOL_ID] = 'deny'
      await runtime.invoke(request)
      const bound = vi.mocked(backend.invoke).mock.calls[1]![0]
      expect(bound.tools.map((tool) => tool.name)).not.toContain('read_skill')
      expect(bound.systemPrompt).not.toContain('Assigned Skills:')
    } finally {
      await runtime.stop()
    }
  })

  it('limits inspection assignments to automatic built-in reads even when writes or plugins would otherwise be allowed', async () => {
    const { runtime, backend, request, managed } = await setup()
    request.access.readOnly = true
    managed.defaultPermission = 'auto'
    managed.id = 'plugin_custom/write'
    try {
      await runtime.invoke(request)
      expect(
        vi.mocked(backend.invoke).mock.calls[0]![0].tools.map((tool) => tool.name),
      ).not.toContain('fixture_lookup')
      managed.id = 'filesystem/read_text_file'
      await runtime.invoke(request)
      expect(vi.mocked(backend.invoke).mock.calls[1]![0].tools.map((tool) => tool.name)).toContain(
        'fixture_lookup',
      )
    } finally {
      await runtime.stop()
    }
  })

  it('removes Agent-disabled tools from discovery without revoking other Agents shared approvals', async () => {
    const { runtime, backend, request } = await setup()
    const ask = vi.fn(async () => ({ approved: true, answer: '' }))
    vi.mocked(backend.invoke).mockImplementation(async (bound) => {
      await bound.tools.find((tool) => tool.name === 'fixture_lookup')?.handler?.({}, invocation())
      return result
    })
    try {
      await runtime.invoke(request, { ask })
      await runtime.invoke(
        {
          ...request,
          tooling: { ...request.tooling!, disabled: ['fixture/lookup', 'app/allowed'] },
        },
        { ask },
      )
      const narrowed = vi.mocked(backend.invoke).mock.calls[1]![0]
      expect(narrowed.tools.map((tool) => tool.name)).not.toContain('fixture_lookup')
      expect(narrowed.tools.map((tool) => tool.name)).not.toContain('allowed')
      expect(narrowed.access.allowedHostTools).not.toContain('fixture_lookup')
      await runtime.invoke(
        {
          ...request,
          key: 'other-agent',
          agent: { ...request.agent, concurrencyKey: 'other-agent' },
        },
        { ask },
      )
      expect(ask).toHaveBeenCalledOnce()
      expect(vi.mocked(backend.invoke).mock.calls[2]![0].tools.map((tool) => tool.name)).toContain(
        'fixture_lookup',
      )
    } finally {
      await runtime.stop()
    }
  })

  it('provides MCP tools in discussions, strips native MCP execution and preserves skills and host authorization', async () => {
    const { runtime, backend, request, close } = await setup()
    request.plugins.push({
      id: 'skill',
      type: 'skill',
      name: 'Skill',
      directory: '/fixture/skill',
      enabled: true,
    })
    const ask = vi.fn(async () => ({ approved: true, answer: '' }))
    vi.mocked(backend.invoke).mockImplementation(async (bound, options) => {
      expect(bound.plugins.map((plugin) => plugin.type)).toEqual(['skill'])
      expect(bound.access.managedTools).toBe(true)
      expect(bound.tools.map((tool) => tool.name)).toEqual([
        'allowed',
        'fixture_lookup',
        'read_tool_result',
        'session_file_list',
        'session_file_read',
        'session_file_write',
        'session_file_delete',
      ])
      expect(
        await options?.authorize?.({ kind: 'read', path: '/outside', intention: 'read' }),
      ).toMatchObject({ kind: 'reject' })
      expect(
        await options?.authorize?.({ kind: 'custom-tool', toolName: 'custom:fixture_lookup' }),
      ).toEqual({ kind: 'approve-once' })
      const lookup = bound.tools.find((tool) => tool.name === 'fixture_lookup')!
      expect(await lookup.handler!({ one: true }, invocation())).toMatchObject({
        status: 'success',
      })
      return result
    })
    expect(await runtime.invoke(request, { ask })).toEqual(result)
    await runtime.invoke({ ...request, key: 'new-native-key' }, { ask })
    expect(ask).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledTimes(2)
    await runtime.stop()
  })

  it('hides deny tools and disables baseline providers for guidance-only invocations', async () => {
    const { runtime, backend, request } = await setup()
    request.tooling!.settings.permissions['fixture/lookup'] = 'deny'
    await runtime.invoke(request)
    expect(
      vi.mocked(backend.invoke).mock.calls[0]![0].tools.map((tool) => tool.name),
    ).not.toContain('fixture_lookup')
    request.tooling!.enabled = false
    await runtime.invoke(request)
    expect(vi.mocked(backend.invoke).mock.calls[1]![0].tools.map((tool) => tool.name)).toEqual([
      'allowed',
      'read_tool_result',
    ])
    await runtime.stop()
  })

  it('uses the same scoped policy for SDK supplemental approval and the exact managed tool call', async () => {
    const { runtime, backend, request } = await setup()
    request.tooling!.projectId = 'project'
    const ask = vi.fn<NonNullable<AgentRunOptions['ask']>>(async () => ({
      approved: true,
      answer: '',
      scope: 'once' as const,
    }))
    vi.mocked(backend.invoke).mockImplementation(async (bound, options) => {
      expect(
        await options!.authorize!({
          kind: 'custom-tool',
          toolName: 'custom:fixture_lookup',
          toolCallId: invocation().toolCallId,
          args: { exact: true },
          managedApprovalRequired: true,
        }),
      ).toEqual({ kind: 'approve-once' })
      const lookup = bound.tools.find((tool) => tool.name === 'fixture_lookup')!
      expect(await lookup.handler!({ exact: true }, invocation())).toMatchObject({
        status: 'success',
      })
      expect(ask).toHaveBeenCalledOnce()
      expect(
        await lookup.handler!({ exact: true }, { ...invocation(), toolCallId: 'another-call' }),
      ).toMatchObject({ status: 'success' })
      expect(ask).toHaveBeenCalledTimes(2)
      return result
    })
    try {
      await runtime.invoke(request, { ask })
      expect(ask.mock.calls[0]![0]).toMatchObject({
        toolApproval: {
          request: {
            toolId: 'fixture/lookup',
            scopes: ['once', 'discussion', 'project'],
          },
        },
      })
    } finally {
      await runtime.stop()
    }
  })

  it('applies Allow all to SDK supplemental requests without admitting native or disabled capabilities', async () => {
    const { runtime, backend, request, services } = await setup()
    await services.grants.setMode(request.tooling!.sessionId, 'allow_all')
    const ask = vi.fn(async () => ({ approved: false, answer: '' }))
    vi.mocked(backend.invoke).mockImplementation(async (bound, options) => {
      expect(
        await options!.authorize!({
          kind: 'custom-tool',
          toolName: 'custom:fixture_lookup',
          toolCallId: invocation().toolCallId,
          args: {},
          managedApprovalRequired: true,
        }),
      ).toMatchObject({ kind: 'approve-once' })
      expect(
        await bound.tools.find((tool) => tool.name === 'fixture_lookup')!.handler!(
          {},
          invocation(),
        ),
      ).toMatchObject({ status: 'success' })
      expect(
        await options!.authorize!({
          kind: 'shell',
          fullCommandText: 'echo native-bypass',
          intention: 'Attempt native execution',
        }),
      ).toMatchObject({ kind: 'reject' })
      expect(
        await options!.authorize!({ kind: 'custom-tool', toolName: 'custom:not_allowed' }),
      ).toMatchObject({ kind: 'reject' })
      return result
    })
    try {
      await runtime.invoke(request, { ask })
      expect(ask).not.toHaveBeenCalled()
      request.tooling!.disabled = ['fixture/lookup']
      vi.mocked(backend.invoke).mockImplementation(async (_bound, options) => {
        expect(
          await options!.authorize!({
            kind: 'custom-tool',
            toolName: 'custom:fixture_lookup',
            args: {},
            managedApprovalRequired: true,
          }),
        ).toMatchObject({ kind: 'reject' })
        return result
      })
      await runtime.invoke(request, { ask })
      expect(ask).not.toHaveBeenCalled()
    } finally {
      await runtime.stop()
    }
  })

  it.each([true, false])(
    'defers SDK requests without call IDs to the real handler and keeps consent call-bound (approved: %s)',
    async (approved) => {
      const { runtime, backend, request, managed } = await setup()
      managed.defaultPermission = 'auto'
      const ask = vi.fn(async () => ({
        approved,
        answer: '',
        scope: 'once' as const,
      }))
      vi.mocked(backend.invoke).mockImplementation(async (bound, options) => {
        expect(
          await options!.authorize!({
            kind: 'custom-tool',
            toolName: 'custom:fixture_lookup',
            args: { exact: true },
            managedApprovalRequired: true,
          }),
        ).toEqual({ kind: 'approve-once' })
        expect(ask).not.toHaveBeenCalled()
        const lookup = bound.tools.find((tool) => tool.name === 'fixture_lookup')!
        expect(await lookup.handler!({ exact: true }, invocation())).toMatchObject({
          status: approved ? 'success' : 'denied',
        })
        expect(ask).toHaveBeenCalledOnce()
        expect(
          await lookup.handler!({ exact: true }, { ...invocation(), toolCallId: 'another-call' }),
        ).toMatchObject({ status: approved ? 'success' : 'denied' })
        expect(ask).toHaveBeenCalledTimes(2)
        expect(managed.handler).toHaveBeenCalledTimes(approved ? 2 : 0)
        return result
      })
      try {
        await runtime.invoke(request, { ask })
      } finally {
        await runtime.stop()
      }
    },
  )

  it('reserves conversation/member ownership through cancellation and releases owned providers before stopping', async () => {
    const { runtime, backend, request, close } = await setup()
    vi.mocked(backend.invoke).mockImplementation(
      async (_request, options) =>
        new Promise((_resolve, reject) => {
          options!.signal!.addEventListener('abort', () => reject(new InterruptedRun()), {
            once: true,
          })
        }),
    )
    const pending = runtime.invoke(request)
    const rejected = expect(pending).rejects.toThrow('Stopped by the user')
    await expect(runtime.invoke(request)).rejects.toThrow('active turn')
    await expect(runtime.invoke({ ...request, key: 'other-key' })).rejects.toThrow(
      'active invocation',
    )
    await vi.waitFor(() => expect(backend.invoke).toHaveBeenCalledOnce())
    await runtime.stop()
    await rejected
    expect(close).toHaveBeenCalledOnce()
    expect(backend.abort).toHaveBeenCalledWith(request.key)
    expect(backend.stop).toHaveBeenCalledOnce()
  })

  it('does not restore an old conversation grant after deny is switched back to ask_once', async () => {
    const { runtime, backend, request } = await setup()
    const ask = vi.fn(async () => ({ approved: true, answer: '' }))
    vi.mocked(backend.invoke).mockImplementation(async (bound) => {
      await bound.tools.find((tool) => tool.name === 'fixture_lookup')?.handler?.({}, invocation())
      return result
    })
    await runtime.invoke(request, { ask })
    request.tooling!.settings.permissions['fixture/lookup'] = 'deny'
    await runtime.invoke(request, { ask })
    delete request.tooling!.settings.permissions['fixture/lookup']
    await runtime.invoke(request, { ask })
    expect(ask).toHaveBeenCalledTimes(2)
    await runtime.stop()
  })
})
