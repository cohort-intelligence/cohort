import { describe, expect, it, vi } from 'vitest'
import { codexToolResult, codexTools } from '../../../../../src/main/agents/adapters/codex/tools'
import type { AgentTool } from '../../../../../src/main/agents/runtime/interfaces/tools'
import type { AgentRunOptions } from '../../../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import type { ToolResult } from '../../../../../src/main/tools/interfaces'
import { codexRequest, deferred } from './test-support'

function fixture(tools: AgentTool[] = [{ name: 'probe', handler: vi.fn(async () => 'Done') }]) {
  const request = codexRequest({
    tools,
    access: { readOnly: false, scope: [], allowedHostTools: tools.map((tool) => tool.name) },
  })
  const controller = new AbortController()
  const events: AgentEvent[] = []
  const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
    kind: 'approve-once',
  }))
  const validateContext = vi.fn(async () => {})
  const bridge = codexTools({
    request,
    controller,
    emit: (event) => events.push(event),
    options: { authorize, validateContext },
  })
  const call = (overrides: Record<string, unknown> = {}) =>
    bridge.call(
      {
        threadId: 'thread',
        turnId: 'turn',
        callId: 'call',
        namespace: null,
        tool: bridge.dynamicTools[0]?.name ?? 'unknown',
        arguments: {},
        ...overrides,
      },
      'thread',
      'turn',
    )
  return { bridge, request, controller, events, authorize, validateContext, call }
}

describe('Codex guarded dynamic tools', () => {
  it('uses bounded namespaced aliases and preserves the original ToolRuntime identity', async () => {
    const handler = vi.fn(async () => 'Done')
    const name = 'a'.repeat(64)
    const f = fixture([{ name, handler }])
    expect(f.bridge.dynamicTools[0]!.name).toHaveLength(64)
    expect(f.bridge.dynamicTools[0]!.name).toMatch(/^cohort_/)
    await expect(f.call()).resolves.toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text: 'Done' }],
    })
    expect(f.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'custom-tool', toolName: name, toolCallId: 'call' }),
    )
    expect(handler).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ toolName: name, toolCallId: 'call', signal: f.controller.signal }),
    )
    expect(f.events).toContainEqual(
      expect.objectContaining({ id: 'call', status: 'running', toolArguments: '{}' }),
    )
    expect(f.events).toContainEqual(
      expect.objectContaining({ id: 'call', status: 'complete', toolResult: 'Done' }),
    )
    expect(f.validateContext).toHaveBeenCalledTimes(3)
  })

  it('preserves names that fit and disambiguates longer aliases within the 64-character limit', () => {
    const longest = 'a'.repeat(57)
    const f = fixture([{ name: longest }, { name: `${longest}b` }, { name: `${longest}c` }])
    const names = f.bridge.dynamicTools.map(({ name }) => name)
    expect(names[0]).toBe(`cohort_${longest}`)
    expect(names.map((name) => name.length)).toEqual([64, 64, 64])
    expect(new Set(names).size).toBe(3)
  })

  it('rejects duplicate definitions, invalid names and non-object tool schemas before registration', () => {
    expect(() => fixture([{ name: 'same' }, { name: 'same' }])).toThrow('Duplicate')
    expect(() => fixture([{ name: 'native.untrusted' }])).toThrow('invalid tool name')
    expect(() =>
      fixture([{ name: 'nonobject', parameters: { type: 'array', items: { type: 'string' } } }]),
    ).toThrow('object JSON Schema')
  })

  it('rejects foreign threads, turns and namespaces before any authorization or handler', () => {
    const handler = vi.fn()
    const f = fixture([{ name: 'probe', handler }])
    expect(() => f.call({ threadId: 'other' })).toThrow('active turn')
    expect(() => f.call({ turnId: 'other' })).toThrow('active turn')
    expect(() => f.call({ namespace: 'native' })).toThrow()
    expect(f.authorize).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  it('does not re-execute duplicate call IDs, unknown tools, or tools outside the host allowlist', async () => {
    const handler = vi.fn(async () => 'Done')
    const f = fixture([{ name: 'probe', handler }])
    await f.call()
    await expect(f.call()).resolves.toMatchObject({ success: false })
    await expect(f.call({ callId: 'unknown', tool: 'apply_patch' })).resolves.toMatchObject({
      success: false,
    })
    f.request.access.allowedHostTools = []
    await expect(f.call({ callId: 'disabled' })).resolves.toMatchObject({ success: false })
    expect(handler).toHaveBeenCalledOnce()
    expect(f.authorize).toHaveBeenCalledOnce()
    expect(
      f.events.filter((event) => event.type === 'activity' && event.status === 'denied'),
    ).toHaveLength(3)
  })

  it('validates arguments before authorization and reports handler failure as a failed tool result', async () => {
    const handler = vi.fn(async () => {
      throw new Error('Tool failed explicitly.')
    })
    const f = fixture([
      {
        name: 'probe',
        parameters: {
          type: 'object',
          properties: { count: { type: 'integer' } },
          required: ['count'],
          additionalProperties: false,
        },
        handler,
      },
    ])
    await expect(f.call({ arguments: { count: 'invalid' } })).resolves.toMatchObject({
      success: false,
    })
    expect(handler).not.toHaveBeenCalled()
    expect(f.authorize).not.toHaveBeenCalled()
    await expect(f.call({ callId: 'valid', arguments: { count: 1 } })).resolves.toEqual({
      success: false,
      contentItems: [{ type: 'inputText', text: 'Tool failed explicitly.' }],
    })
    expect(f.events).toContainEqual(
      expect.objectContaining({
        type: 'activity',
        status: 'failed',
        detail: 'Tool failed explicitly.',
      }),
    )
  })

  it('defaults to deny without permission handling and honors rejected decisions', async () => {
    const f = fixture()
    f.authorize.mockResolvedValueOnce({ kind: 'reject', feedback: 'Manual approval declined.' })
    await expect(f.call()).resolves.toMatchObject({
      success: false,
      contentItems: [{ type: 'inputText', text: 'Manual approval declined.' }],
    })
    const request = codexRequest({
      tools: [{ name: 'probe', handler: vi.fn() }],
      access: { readOnly: false, scope: [], allowedHostTools: ['probe'] },
    })
    const bridge = codexTools({
      request,
      controller: new AbortController(),
      emit: () => {},
      options: {},
    })
    await expect(
      bridge.call(
        {
          threadId: 'thread',
          turnId: 'turn',
          callId: 'call',
          namespace: null,
          tool: 'cohort_probe',
          arguments: {},
        },
        'thread',
        'turn',
      ),
    ).resolves.toMatchObject({ success: false })
    expect(request.tools[0]!.handler).not.toHaveBeenCalled()
  })

  it('revalidates context after approval and drains handlers after cancellation', async () => {
    const entered = deferred()
    const cleanup = deferred()
    const ended = vi.fn()
    const f = fixture([
      {
        name: 'probe',
        handler: async (_args, context) => {
          entered.resolve()
          await new Promise<void>((resolve) =>
            context.signal!.addEventListener('abort', () => resolve(), { once: true }),
          )
          await cleanup.promise
          ended()
          return 'Done'
        },
      },
    ])
    const run = f.call()
    const stopped = expect(run).rejects.toThrow('Stopped')
    await entered.promise
    f.controller.abort()
    f.bridge.stop()
    const drained = vi.fn()
    const drain = f.bridge.drain().then(drained)
    expect(drained).not.toHaveBeenCalled()
    expect(() => f.call({ callId: 'late' })).toThrow('Stopped')
    cleanup.resolve()
    await drain
    await stopped
    expect(ended).toHaveBeenCalledOnce()
  })

  it('preserves errors, structured content, images, audio and paged output shape', () => {
    const result: ToolResult = {
      type: 'tool_result',
      status: 'denied',
      content: [
        { type: 'text', text: 'Denied.' },
        { type: 'image', data: 'image', mimeType: 'image/png' },
        { type: 'audio', data: 'audio', mimeType: 'audio/wav' },
        { type: 'resource', resource: { uri: 'fixture://resource', text: 'Resource text.' } },
      ],
      structuredContent: { detail: 'structured' },
      page: { resultId: 'result', page: 1, totalPages: 2, nextPage: 2, truncated: true },
    }
    const output = codexToolResult(result)
    expect(output.success).toBe(false)
    expect(output.contentItems).toContainEqual({
      type: 'inputImage',
      imageUrl: 'data:image/png;base64,image',
    })
    expect(output.contentItems).toContainEqual({
      type: 'inputAudio',
      audioUrl: 'data:audio/wav;base64,audio',
    })
    expect(JSON.stringify(output)).toContain('cohort_read_tool_result')
    expect(JSON.stringify(output)).toContain('Output is incomplete')
    expect(JSON.stringify(output)).toContain('Structured result')
    expect(JSON.stringify(output)).toContain('Resource text.')
  })
})
