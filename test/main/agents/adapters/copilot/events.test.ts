import type { SessionEvent } from '@github/copilot-sdk'
import { describe, expect, it, vi } from 'vitest'
import { callbacks, idleEvent, sdk, setup, tools } from './test-support'

describe('Copilot adapter events', () => {
  it('forwards otherwise invisible SDK activity only while this invocation owns the session', async () => {
    const { harness, context } = await setup()
    const current = callbacks()
    sdk.autoIdle = false
    let savedListener!: (event: SessionEvent) => void
    const event: SessionEvent = {
      id: 'sdk-event',
      parentId: null,
      timestamp: new Date().toISOString(),
      type: 'session.idle',
      ephemeral: true,
      data: {},
    }
    sdk.send = async () => {
      savedListener = sdk.listener!
      savedListener(event)
    }
    await harness.run(context, 'Inspect', [], current)
    expect(current.event).toHaveBeenCalledExactlyOnceWith({ type: 'runtime_activity' })
    savedListener(event)
    expect(current.event).toHaveBeenCalledOnce()
    const next = callbacks()
    sdk.send = async () => {
      savedListener(event)
      sdk.listener?.(event)
    }
    await harness.run(context, 'Another turn', [], next)
    expect(next.event).toHaveBeenCalledExactlyOnceWith({ type: 'runtime_activity' })
    expect(current.event).toHaveBeenCalledOnce()
    await harness.stop()
  })

  it('forwards exposed reasoning and bounded tool details without mixing native sub-agents', async () => {
    const { harness, context } = await setup()
    const current = callbacks()
    const metadata = { id: 'sdk-event', parentId: null, timestamp: new Date().toISOString() }
    const events: SessionEvent[] = [
      {
        ...metadata,
        type: 'assistant.reasoning_delta',
        ephemeral: true,
        data: { reasoningId: 'reasoning', deltaContent: 'Inspect ' },
      },
      {
        ...metadata,
        type: 'assistant.reasoning_delta',
        ephemeral: true,
        data: { reasoningId: 'reasoning', deltaContent: 'the source.' },
      },
      {
        ...metadata,
        type: 'assistant.reasoning',
        agentId: 'native-child',
        data: { reasoningId: 'child', content: 'Unrelated native Agent' },
      },
      {
        ...metadata,
        type: 'assistant.reasoning',
        data: { reasoningId: 'reasoning', content: 'Inspect the source before answering.' },
      },
      {
        ...metadata,
        type: 'tool.execution_start',
        data: {
          toolCallId: 'tool',
          toolName: 'view',
          arguments: { path: 'feature.ts', apiKey: 'synthetic-key' },
        },
      },
      {
        ...metadata,
        type: 'tool.execution_complete',
        data: {
          toolCallId: 'tool',
          success: true,
          result: {
            content: 'Model-facing summary',
            detailedContent: `File contents\nBearer synthetic-token\n${'x'.repeat(12_000)}`,
          },
        },
      },
      {
        ...metadata,
        type: 'assistant.message',
        data: { messageId: 'answer', content: 'Final answer' },
      },
    ]
    sdk.send = async () => {
      const listener = sdk.listener
      if (!listener) throw new Error('Expected an active SDK event listener.')
      for (const event of events) listener(event)
    }
    await harness.run(context, 'Inspect the source', [], current)
    expect(vi.mocked(current.event).mock.calls.map(([event]) => event)).toEqual([
      { type: 'reasoning_delta', id: 'reasoning', content: 'Inspect ' },
      { type: 'reasoning_delta', id: 'reasoning', content: 'the source.' },
      { type: 'reasoning', id: 'reasoning', content: 'Inspect the source before answering.' },
      {
        type: 'activity',
        id: 'tool',
        label: 'view',
        detail: '',
        toolArguments: JSON.stringify({ path: 'feature.ts', apiKey: '[redacted]' }, null, 2),
        status: 'running',
      },
      {
        type: 'activity',
        id: 'tool',
        label: '',
        detail: '',
        toolResult: expect.stringMatching(
          /^File contents\n\[redacted\]\nx+\n\[Preview truncated\]$/,
        ),
        status: 'complete',
      },
      { type: 'message', id: 'answer', content: 'Final answer' },
      { type: 'runtime_activity' },
    ])
    expect(sdk.configs[0]!.streaming).toBe(true)
    expect(sdk.configs[0]!.reasoningSummary).toBe('detailed')
    await harness.stop()
  })

  it('reports the tokens of each model call without treating the billing multiplier as a cost', async () => {
    const { harness, context } = await setup()
    const current = callbacks()
    const metadata = { id: 'sdk-event', parentId: null, timestamp: new Date().toISOString() }
    const events: SessionEvent[] = [
      {
        ...metadata,
        type: 'assistant.usage',
        ephemeral: true,
        data: {
          model: 'model-1',
          inputTokens: 1_200,
          outputTokens: 80,
          cacheReadTokens: 1_000,
          reasoningTokens: 30,
          cost: 1,
          duration: 900,
        },
      },
      { ...metadata, type: 'assistant.usage', ephemeral: true, data: { model: 'model-1' } },
      {
        ...metadata,
        type: 'assistant.usage',
        ephemeral: true,
        data: { model: 'model-1', inputTokens: 1_500, outputTokens: 40 },
      },
    ]
    sdk.send = async () => {
      for (const event of events) sdk.listener!(event)
    }
    await harness.run(context, 'Inspect the source', [], current)
    expect(vi.mocked(current.event).mock.calls.map(([event]) => event)).toEqual([
      {
        type: 'usage',
        usage: {
          inputTokens: 1_200,
          outputTokens: 80,
          cachedInputTokens: 1_000,
          reasoningTokens: 30,
        },
      },
      { type: 'runtime_activity' },
      { type: 'usage', usage: { inputTokens: 1_500, outputTokens: 40 } },
      { type: 'runtime_activity' },
    ])
    await harness.stop()
  })

  it.each(['quiet', 'streaming'])(
    'keeps a %s turn active beyond the former deadline until root idle',
    async (mode) => {
      const { harness, context } = await setup()
      await harness.connect()
      sdk.autoIdle = false
      vi.useFakeTimers()
      try {
        const settled = vi.fn()
        const run = harness.run(context, 'Take as long as needed', [], callbacks())
        void run.then(settled, settled)
        await vi.waitFor(() => expect(sdk.prompts).toHaveLength(1))
        for (let step = 0; step < 4; step++) {
          await vi.advanceTimersByTimeAsync(10 * 60_000)
          if (mode === 'streaming') {
            sdk.listener?.({
              id: `delta-${step}`,
              parentId: null,
              timestamp: new Date().toISOString(),
              type: 'assistant.message_delta',
              ephemeral: true,
              data: { messageId: 'answer', deltaContent: 'Still working. ' },
            })
          }
          expect(settled).not.toHaveBeenCalled()
          expect(sdk.abort).not.toHaveBeenCalled()
        }
        sdk.listener?.({ ...idleEvent(), agentId: 'native-child' })
        sdk.listener?.({ ...idleEvent(), data: { mode: 'autopilot' } })
        sdk.listener?.({
          id: 'answer',
          parentId: null,
          timestamp: new Date().toISOString(),
          type: 'assistant.message',
          data: { messageId: 'answer', content: 'Final answer' },
        })
        await vi.advanceTimersByTimeAsync(0)
        expect(settled).not.toHaveBeenCalled()
        sdk.listener?.(idleEvent())
        await run
        expect(settled).toHaveBeenCalledOnce()
        expect(sdk.listener).toBeUndefined()
      } finally {
        vi.useRealTimers()
        await harness.stop()
      }
    },
  )

  it.each(['approval', 'tool'])(
    'does not time out while waiting for a long-running %s',
    async (kind) => {
      const { harness, context } = await setup()
      await harness.connect()
      const current = callbacks()
      let release!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      const handler = vi.fn(async () => {
        await pending
        return 'Tool completed'
      })
      if (kind === 'approval') {
        vi.mocked(current.ask).mockImplementation(async () => {
          await pending
          return { approved: true, answer: 'yes' }
        })
      }
      sdk.send = async () => {
        const config = sdk.configs[0]!
        if (kind === 'approval') {
          await config.onPermissionRequest!(
            {
              kind: 'custom-tool',
              toolName: 'custom:project_diff',
              toolDescription: 'Get diff',
              managedApprovalRequired: true,
            },
            { sessionId: 'session' },
          )
        } else {
          await config.tools![0]!.handler!(
            {},
            { sessionId: 'session', toolCallId: 'call', toolName: 'project_diff', arguments: {} },
          )
        }
      }
      vi.useFakeTimers()
      try {
        const settled = vi.fn()
        const run = harness.run(
          context,
          'Wait for the result',
          [{ ...tools('')[0]!, handler }],
          current,
        )
        void run.then(settled, settled)
        await vi.waitFor(() =>
          expect(kind === 'approval' ? current.ask : handler).toHaveBeenCalledOnce(),
        )
        await vi.advanceTimersByTimeAsync(40 * 60_000)
        expect(settled).not.toHaveBeenCalled()
        expect(sdk.abort).not.toHaveBeenCalled()
        release()
        await run
        expect(current.releaseApprovals).toHaveBeenCalled()
        expect(sdk.listener).toBeUndefined()
      } finally {
        release()
        vi.useRealTimers()
        await harness.stop()
      }
    },
  )
})
