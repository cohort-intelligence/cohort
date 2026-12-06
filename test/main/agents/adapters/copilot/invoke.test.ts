import { sdk, createTestRuntime as createAgentRuntime } from './test-support'
import { describe, expect, it, vi } from 'vitest'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import type { AgentRunOptions } from '../../../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentTool } from '../../../../../src/main/agents/runtime/interfaces/tools'

function message(id: string, content: string) {
  sdk.listener?.({
    id: `event:${id}`,
    parentId: null,
    timestamp: new Date().toISOString(),
    type: 'assistant.message',
    data: { messageId: id, content },
  })
}

describe('Copilot implementation of the portable invocation contract', () => {
  it.each([false, true])(
    'returns the same complete result with a stream consumer set to %s',
    async (stream) => {
      const runtime = createAgentRuntime(await temporaryDirectory())
      const events: AgentEvent[] = []
      sdk.send = async () => {
        sdk.listener?.({
          id: 'delta',
          parentId: null,
          timestamp: new Date().toISOString(),
          type: 'assistant.message_delta',
          ephemeral: true,
          data: { messageId: 'answer', deltaContent: 'Draft' },
        })
        message('answer', 'Final answer')
        message('next', 'Next step')
        sdk.listener?.({
          id: 'reasoning',
          parentId: null,
          timestamp: new Date().toISOString(),
          type: 'assistant.reasoning',
          data: { reasoningId: 'answer', content: 'Separate reasoning' },
        })
      }
      const result = await runtime.invoke(
        agentRequest(),
        stream ? { onEvent: (event) => events.push(event) } : {},
      )
      expect(result).toEqual({
        content: 'Final answer\n\nNext step',
        messages: [
          { id: 'answer', content: 'Final answer' },
          { id: 'next', content: 'Next step' },
        ],
        reasoning: [{ id: 'answer', content: 'Separate reasoning' }],
        warnings: [],
      })
      if (stream) expect(events.some((event) => event.type === 'delta')).toBe(true)
      else expect(events).toEqual([])
      await runtime.stop()
    },
  )

  it('supports AbortSignal cancellation while send has not acknowledged the prompt', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    const controller = new AbortController()
    let acknowledged!: () => void
    const gate = new Promise<void>((resolve) => {
      acknowledged = resolve
    })
    const sending = vi.fn(async () => gate)
    sdk.send = sending
    sdk.autoIdle = false
    const result = runtime.invoke(agentRequest(), { signal: controller.signal })
    const rejected = expect(result).rejects.toThrow('Stopped by the user.')
    await vi.waitFor(() => expect(sending).toHaveBeenCalledOnce())
    controller.abort()
    await rejected
    expect(sdk.abort).toHaveBeenCalled()
    acknowledged()
    await runtime.stop()
  })

  it('does not create an SDK client for a pre-cancelled invocation', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    const controller = new AbortController()
    controller.abort()
    await expect(runtime.invoke(agentRequest(), { signal: controller.signal })).rejects.toThrow(
      'Stopped by the user.',
    )
    expect(sdk.clients).toEqual([])
    await runtime.stop()
  })

  it('exposes policy-blocked Plugins to both complete callers and stream consumers', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    const onEvent = vi.fn()
    const result = await runtime.invoke(
      agentRequest({
        plugins: [
          {
            id: 'external',
            name: 'External',
            type: 'mcp',
            transport: 'http',
            enabled: true,
            command: '',
            args: [],
            environment: [],
            url: 'https://example.invalid/mcp',
          },
        ],
      }),
      { onEvent },
    )
    expect(result.warnings).toEqual([
      { pluginId: 'external', message: expect.stringContaining('read-only policy') },
    ])
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'activity',
        label: 'Plugin unavailable',
        status: 'denied',
      }),
    )
    expect(sdk.configs[0]!.mcpServers).toEqual({})
    await runtime.stop()
  })

  it('rejects native permissions explicitly when no authorization callback is configured', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    sdk.send = async () => {
      expect(
        await sdk.configs[0]!.onPermissionRequest!(
          { kind: 'read', path: '.', intention: 'Inspect' },
          { sessionId: 'session' },
        ),
      ).toEqual({
        kind: 'reject',
        feedback: 'No permission handler is configured for this Agent runtime.',
      })
    }
    await runtime.invoke(agentRequest())
    await runtime.stop()
  })

  it('translates managed permissions and host invocations without passing SDK-only metadata out', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    const handler = vi.fn<NonNullable<AgentTool['handler']>>(async () => 'tool result')
    const authorize = vi.fn<NonNullable<AgentRunOptions['authorize']>>(async () => ({
      kind: 'reject',
      feedback: 'Managed approval declined',
    }))
    sdk.send = async () => {
      const config = sdk.configs[0]!
      const tool = config.tools![0]!
      expect(tool.skipPermission).toBeUndefined()
      expect(
        await config.onPermissionRequest!(
          {
            kind: 'custom-tool',
            toolName: 'custom:lookup',
            toolDescription: 'Lookup',
            managedApprovalRequired: true,
            toolCallId: 'managed',
          },
          { sessionId: 'session' },
        ),
      ).toMatchObject({ kind: 'reject' })
      await tool.handler!(
        { key: 'value' },
        {
          sessionId: 'session',
          toolCallId: 'lookup',
          toolName: 'lookup',
          arguments: { key: 'value' },
          traceparent: 'sdk-only-trace',
        },
      )
    }
    await runtime.invoke(
      agentRequest({
        tools: [{ name: 'lookup', parameters: { type: 'object' }, handler }],
        access: { readOnly: true, scope: [], allowedHostTools: ['lookup'] },
      }),
      { authorize },
    )
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'custom-tool',
        managedApprovalRequired: true,
        toolCallId: 'managed',
      }),
    )
    const invocation = handler.mock.calls[0]![1]
    expect(invocation.signal).toBeInstanceOf(AbortSignal)
    expect(invocation).not.toHaveProperty('traceparent')
    await runtime.stop()
  })

  it('retains reusable sessions but recreates code context when directory or source identity changes', async () => {
    const runtime = createAgentRuntime(await temporaryDirectory())
    const request = agentRequest()
    await runtime.invoke(request)
    await runtime.invoke({ ...request, prompt: 'Follow-up' })
    expect(sdk.configs).toHaveLength(1)
    await runtime.invoke({
      ...request,
      directory: '/another/worktree',
      sessionContext: 'source-v2',
    })
    expect(sdk.configs).toHaveLength(2)
    expect(sdk.configs[1]!.workingDirectory).toBe('/another/worktree')
    expect(sdk.disconnect).toHaveBeenCalledOnce()
    await runtime.stop()
  })
})
