import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it, vi } from 'vitest'
import { agentRequest } from '../../../../support/agent-runtime'
import type { AgentRunOptions } from '../../../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentTool } from '../../../../../src/main/agents/runtime/interfaces/tools'
import { claudeTools } from '../../../../../src/main/agents/adapters/claude/tools'
import { mcpToolResult } from '../../../../../src/main/agents/adapters/mcp-tool-result'

async function setup(options: AgentRunOptions = {}, allowed = true) {
  const handler = vi.fn<NonNullable<AgentTool['handler']>>(async () => 'tool output')
  const controller = new AbortController()
  const emit = vi.fn()
  const request = agentRequest({
    tools: [
      {
        name: 'inspect',
        description: 'Read selected context',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', minLength: 1 },
            count: { type: 'integer', minimum: 1 },
          },
          required: ['path'],
          additionalProperties: false,
        },
        handler,
      },
    ],
    access: {
      readOnly: true,
      scope: [],
      allowedHostTools: allowed ? ['inspect'] : [],
      managedTools: true,
    },
  })
  const bridge = claudeTools({ request, options, controller, emit })
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'cohort-claude-test', version: '1.0.0' })
  await bridge.server.instance.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    ...bridge,
    handler,
    controller,
    emit,
    client,
    request,
    close: async () => {
      await client.close()
      await bridge.server.instance.close()
    },
  }
}

function permissionContext(controller: AbortController): Parameters<CanUseTool>[2] {
  return {
    signal: controller.signal,
    toolUseID: 'tool-call',
    requestId: 'request',
    mcpServer: { source: 'sdk', name: 'cohort' },
  }
}
function preInput(name: string): Parameters<HookCallback>[0] {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sdk-session',
    transcript_path: '',
    cwd: 'unused',
    tool_name: name,
    tool_input: { path: 'README' },
    tool_use_id: 'sdk-tool-call',
    mcp_server: { source: 'sdk', name: 'cohort' },
  }
}

describe('Claude Code in-process MCP bridge', () => {
  it('advertises the real Cohort schema and invokes the guarded handler with portable metadata', async () => {
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
      kind: 'approve-once',
    }))
    const validateContext = vi.fn(async () => {})
    const run = await setup({ authorize, validateContext })
    try {
      const tools = await run.client.listTools()
      expect(tools.tools).toEqual([
        expect.objectContaining({
          name: 'inspect',
          inputSchema: expect.objectContaining({ required: ['path'], additionalProperties: false }),
        }),
      ])
      const pre = run.hooks!.PreToolUse![0]!.hooks[0]!
      await pre(preInput('mcp__cohort__inspect'), 'sdk-tool-call', {
        signal: run.controller.signal,
      })
      expect(
        await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } }),
      ).toMatchObject({
        content: [{ type: 'text', text: 'tool output' }],
      })
      expect(authorize).toHaveBeenCalledWith({
        kind: 'custom-tool',
        toolCallId: 'sdk-tool-call',
        toolName: 'inspect',
        toolDescription: 'Read selected context',
        args: { path: 'README' },
      })
      expect(run.handler).toHaveBeenCalledWith(
        { path: 'README' },
        {
          sessionId: 'conversation',
          toolCallId: 'sdk-tool-call',
          toolName: 'inspect',
          arguments: { path: 'README' },
          signal: expect.any(AbortSignal),
        },
      )
      expect(validateContext.mock.calls.length).toBeGreaterThanOrEqual(4)
      expect(run.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'sdk-tool-call',
          status: 'running',
          toolArguments: JSON.stringify({ path: 'README' }, null, 2),
        }),
      )
      expect(run.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'sdk-tool-call',
          status: 'complete',
          toolResult: 'tool output',
        }),
      )
    } finally {
      await run.close()
    }
  })

  it.each(['missing-authorizer', 'rejected', 'not-allowed'] as const)(
    'denies %s without running a host action',
    async (reason) => {
      const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
        kind: 'reject',
        feedback: 'Not approved',
      }))
      const run = await setup(
        reason === 'missing-authorizer' ? {} : { authorize },
        reason !== 'not-allowed',
      )
      try {
        const result = await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })
        expect(result.isError).toBe(true)
        expect(run.handler).not.toHaveBeenCalled()
        expect(run.emit).toHaveBeenCalledWith(expect.objectContaining({ status: 'denied' }))
      } finally {
        await run.close()
      }
    },
  )

  it('does not rely on the SDK permission callback to enforce Cohort authorization', async () => {
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
      kind: 'reject',
      feedback: 'Cohort denied',
    }))
    const run = await setup({ authorize })
    try {
      expect(
        await run.canUseTool(
          'mcp__cohort__inspect',
          { path: 'README' },
          permissionContext(run.controller),
        ),
      ).toEqual({ behavior: 'allow' })
      const result = await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })
      expect(result.isError).toBe(true)
      expect(authorize).toHaveBeenCalledOnce()
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      await run.close()
    }
  })

  it.each([
    'Bash',
    'Read',
    'Agent',
    'AskUserQuestion',
    'mcp__other__inspect',
    'mcp__cohort__unknown',
  ])('rejects unregistered/native tool %s', async (name) => {
    const run = await setup()
    try {
      expect(await run.canUseTool(name, {}, permissionContext(run.controller))).toMatchObject({
        behavior: 'deny',
      })
      const pre = run.hooks!.PreToolUse![0]!.hooks[0]!
      expect(
        await pre(preInput(name), 'sdk-tool-call', { signal: run.controller.signal }),
      ).toMatchObject({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
      })
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      await run.close()
    }
  })

  it('does not trust a configured MCP server impersonating the Cohort name', async () => {
    const run = await setup()
    try {
      expect(
        await run.canUseTool(
          'mcp__cohort__inspect',
          {},
          {
            ...permissionContext(run.controller),
            mcpServer: { name: 'cohort', source: 'project' },
          },
        ),
      ).toMatchObject({ behavior: 'deny' })
    } finally {
      await run.close()
    }
  })

  it('forwards mandatory SDK ask rules to the Cohort managed-approval callback', async () => {
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
      kind: 'reject',
      feedback: 'User declined managed approval',
    }))
    const run = await setup({ authorize })
    try {
      const result = await run.canUseTool(
        'mcp__cohort__inspect',
        { path: 'README' },
        {
          ...permissionContext(run.controller),
          matchedAskRule: {
            source: 'policySettings',
            toolName: 'mcp__cohort__inspect',
            ruleContent: '*',
          },
        },
      )
      expect(result).toMatchObject({ behavior: 'deny', message: 'User declined managed approval' })
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'custom-tool',
          toolName: 'inspect',
          managedApprovalRequired: true,
        }),
      )
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      await run.close()
    }
  })

  it.each([{ path: '' }, { path: 'README', count: 0 }, { path: 'README', unexpected: true }])(
    'validates JSON Schema before executing invalid arguments %j',
    async (args) => {
      const run = await setup({ authorize: async () => ({ kind: 'approve-once' }) })
      try {
        expect((await run.client.callTool({ name: 'inspect', arguments: args })).isError).toBe(true)
        expect(run.handler).not.toHaveBeenCalled()
      } finally {
        await run.close()
      }
    },
  )

  it('rechecks context after permission before any host side effect', async () => {
    const validateContext = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('Context revoked'))
    const run = await setup({ validateContext, authorize: async () => ({ kind: 'approve-once' }) })
    try {
      expect(
        await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } }),
      ).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'Context revoked' }],
      })
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      await run.close()
    }
  })

  it('passes cancellation to the Cohort handler and never executes after a cancelled approval', async () => {
    let decide!: () => void
    const approval = new Promise<void>((resolve) => {
      decide = resolve
    })
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => {
      await approval
      return { kind: 'approve-once' }
    })
    const run = await setup({ authorize })
    try {
      const result = run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })
      await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce())
      run.controller.abort()
      decide()
      expect((await result).isError).toBe(true)
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      await run.close()
    }
  })

  it('drains pending approvals and rejects late callbacks after terminal shutdown', async () => {
    let decide!: () => void
    const approval = new Promise<void>((resolve) => {
      decide = resolve
    })
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => {
      await approval
      return { kind: 'approve-once' }
    })
    const run = await setup({ authorize })
    let drained = false
    let draining: Promise<void> | undefined
    try {
      const pending = run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })
      await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce())
      draining = run.drain().then(() => {
        drained = true
      })
      expect(
        (await run.client.callTool({ name: 'inspect', arguments: { path: 'late' } })).isError,
      ).toBe(true)
      await expect(
        run.canUseTool('mcp__cohort__inspect', {}, permissionContext(run.controller)),
      ).rejects.toThrow('Stopped by the user')
      const pre = run.hooks!.PreToolUse![0]!.hooks[0]!
      await expect(
        pre(preInput('mcp__cohort__inspect'), 'sdk-tool-call', { signal: run.controller.signal }),
      ).rejects.toThrow('Stopped by the user')
      expect(drained).toBe(false)
      expect(authorize).toHaveBeenCalledOnce()
      expect(run.handler).not.toHaveBeenCalled()
      decide()
      expect((await pending).isError).toBe(true)
      await draining
      expect(drained).toBe(true)
      expect(run.handler).not.toHaveBeenCalled()
    } finally {
      decide()
      await draining
      await run.close()
    }
  })

  it.each(['cancel', 'terminal'] as const)(
    'does not start a host handler when its running event causes %s',
    async (reason) => {
      const run = await setup({ authorize: async () => ({ kind: 'approve-once' }) })
      run.emit.mockImplementation((event) => {
        if (event.type === 'activity' && event.status === 'running') {
          if (reason === 'cancel') run.controller.abort()
          else run.stop()
        }
      })
      try {
        expect(
          (await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })).isError,
        ).toBe(true)
        expect(run.handler).not.toHaveBeenCalled()
        await run.drain()
      } finally {
        await run.close()
      }
    },
  )

  it('reports host failures and denial ToolResults as errors, never successful execution evidence', async () => {
    const run = await setup({ authorize: async () => ({ kind: 'approve-once' }) })
    try {
      run.handler.mockRejectedValueOnce(new Error('Host action failed'))
      expect(
        (await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })).isError,
      ).toBe(true)
      expect(run.emit).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'failed', detail: 'Host action failed' }),
      )
      run.handler.mockResolvedValueOnce({
        type: 'tool_result',
        status: 'denied',
        content: [{ type: 'text', text: 'Denied by Cohort' }],
      })
      expect(
        (await run.client.callTool({ name: 'inspect', arguments: { path: 'README' } })).isError,
      ).toBe(true)
      expect(run.emit).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'denied', toolResult: 'Denied by Cohort' }),
      )
    } finally {
      await run.close()
    }
  })

  it('explicitly rejects unsupported tool schemas and invalid or duplicate tool names before query', () => {
    for (const tools of [
      [{ name: 'invalid:name' }],
      [{ name: 'same' }, { name: 'same' }],
      [{ name: 'bad-schema', parameters: { type: 'string' } }],
    ]) {
      expect(() =>
        claudeTools({
          request: agentRequest({ tools }),
          options: {},
          controller: new AbortController(),
          emit: () => {},
        }),
      ).toThrow()
    }
  })

  it('preserves structured binary, resource and pagination output without silent drops', () => {
    const content = [
      { type: 'text', text: 'Page data' },
      { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
      { type: 'audio', data: 'YXVkaW8=', mimeType: 'audio/wav' },
      { type: 'resource_link', uri: 'https://example.invalid', name: 'Resource' },
      {
        type: 'resource',
        resource: { uri: 'file:///README', text: 'Resource text', blob: 'YmxvYg==' },
      },
    ]
    const result = mcpToolResult({
      type: 'tool_result',
      status: 'error',
      content,
      structuredContent: { problem: 'failed' },
      page: { resultId: 'result-id', page: 1, totalPages: 2, nextPage: 2, truncated: true },
    })
    expect(result.isError).toBe(true)
    expect(result.content).toEqual(
      expect.arrayContaining([
        ...content.slice(0, 4),
        {
          type: 'resource',
          resource: { uri: 'file:///README', text: 'Resource text', mimeType: undefined },
        },
        {
          type: 'resource',
          resource: { uri: 'file:///README', blob: 'YmxvYg==', mimeType: undefined },
        },
        { type: 'text', text: expect.stringContaining('read_tool_result') },
        { type: 'text', text: expect.stringContaining('Structured result') },
      ]),
    )
  })
})
