import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import { AgentResultCollector } from '../../../../../src/main/agents/runtime/result'
import { ClaudeEvents } from '../../../../../src/main/agents/adapters/claude/events'

function frame(value: unknown): SDKMessage {
  return value as SDKMessage
}

function capture() {
  const collector = new AgentResultCollector()
  const events: AgentEvent[] = []
  const translator = new ClaudeEvents((event) => {
    collector.event(event)
    events.push(event)
  })
  return {
    collector,
    events,
    translator,
    accept: (message: unknown) => translator.accept(frame(message)),
    partial: (event: unknown) =>
      translator.accept(frame({ type: 'stream_event', parent_tool_use_id: null, event })),
    success: (result: string) =>
      translator.accept(
        frame({
          type: 'result',
          subtype: 'success',
          result,
          uuid: 'result',
          is_error: false,
          permission_denials: [],
        }),
      ),
  }
}

describe('Claude Code event and result translation', () => {
  it('streams text and SDK-provided thinking without duplicating completed blocks', () => {
    const events: AgentEvent[] = []
    const result = new AgentResultCollector()
    const translator = new ClaudeEvents((event) => {
      result.event(event)
      events.push(event)
    })
    const partial = (event: unknown) =>
      translator.accept(frame({ type: 'stream_event', parent_tool_use_id: null, event }))
    partial({ type: 'message_start', message: { id: 'answer' } })
    partial({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '' },
    })
    partial({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'Visible reasoning' },
    })
    partial({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    partial({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'text_delta', text: 'Final ' },
    })
    partial({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'text_delta', text: 'answer' },
    })
    for (const content of [
      [{ type: 'thinking', thinking: 'Visible reasoning' }],
      [{ type: 'text', text: 'Final answer' }],
    ])
      translator.accept(
        frame({ type: 'assistant', parent_tool_use_id: null, message: { id: 'answer', content } }),
      )
    translator.accept(
      frame({
        type: 'result',
        subtype: 'success',
        result: 'Final answer',
        is_error: false,
        permission_denials: [],
      }),
    )
    expect(result.result()).toEqual({
      content: 'Final answer',
      messages: [{ id: 'answer:1', content: 'Final answer' }],
      reasoning: [{ id: 'answer:0', content: 'Visible reasoning' }],
      warnings: [],
    })
    expect(events).toContainEqual({ type: 'delta', id: 'answer:1', content: 'Final ' })
    expect(events).toContainEqual({
      type: 'reasoning_delta',
      id: 'answer:0',
      content: 'Visible reasoning',
    })
  })

  it('uses authoritative completed text instead of a different partial draft', () => {
    const collector = new AgentResultCollector()
    const translator = new ClaudeEvents((event) => collector.event(event))
    translator.accept(
      frame({ type: 'stream_event', event: { type: 'message_start', message: { id: 'answer' } } }),
    )
    translator.accept(
      frame({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: 'Draft' },
        },
      }),
    )
    translator.accept(
      frame({
        type: 'assistant',
        message: { id: 'answer', content: [{ type: 'text', text: 'Final' }] },
      }),
    )
    expect(collector.result().content).toBe('Final')
  })

  it.each(['Final', ''])(
    'repairs a stream-only draft with authoritative final text %j',
    (final) => {
      const collector = new AgentResultCollector()
      const events: AgentEvent[] = []
      const translator = new ClaudeEvents((event) => {
        collector.event(event)
        events.push(event)
      })
      translator.accept(
        frame({
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'answer' } },
        }),
      )
      translator.accept(
        frame({
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: 'Draft' },
          },
        }),
      )
      translator.accept(
        frame({
          type: 'result',
          subtype: 'success',
          result: final,
          uuid: 'result',
          is_error: false,
          permission_denials: [],
        }),
      )
      expect(collector.result()).toMatchObject({
        content: final,
        messages: [{ id: 'answer:0', content: final }],
      })
      expect(events).toContainEqual({ type: 'message', id: 'answer:0', content: final })
    },
  )

  it('preserves earlier completed commentary when the authoritative final message is missing', () => {
    const run = capture()
    run.accept({
      type: 'assistant',
      message: { id: 'commentary', content: [{ type: 'text', text: 'Checking the files.' }] },
    })
    run.success('Final answer')
    expect(run.collector.result()).toMatchObject({
      content: 'Checking the files.\n\nFinal answer',
      messages: [
        { id: 'commentary:0', content: 'Checking the files.' },
        { id: 'result', content: 'Final answer' },
      ],
    })
  })

  it.each(['assistant', 'stream'] as const)(
    'repairs a completed final message identified by its %s stop reason without replacing commentary',
    (source) => {
      const run = capture()
      run.accept({
        type: 'assistant',
        message: {
          id: 'commentary',
          content: [{ type: 'text', text: 'Checking the files.' }],
          stop_reason: 'tool_use',
        },
      })
      run.accept({
        type: 'assistant',
        message: {
          id: 'answer',
          content: [{ type: 'text', text: 'Draft' }],
          stop_reason: source === 'assistant' ? 'end_turn' : null,
        },
      })
      if (source === 'stream')
        run.partial({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
      run.success('Final')
      expect(run.collector.result()).toMatchObject({
        content: 'Checking the files.\n\nFinal',
        messages: [
          { id: 'commentary:0', content: 'Checking the files.' },
          { id: 'answer:0', content: 'Final' },
        ],
      })
      expect(run.events).toContainEqual({ type: 'message', id: 'answer:0', content: 'Final' })
    },
  )

  it('repairs multi-block partial final output without dropping earlier commentary or reasoning', () => {
    const run = capture()
    run.accept({
      type: 'assistant',
      message: { id: 'commentary', content: [{ type: 'text', text: 'Checking the files.' }] },
    })
    run.partial({ type: 'message_start', message: { id: 'answer' } })
    run.partial({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: 'Separate reasoning' },
    })
    run.partial({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'text', text: 'Draft one' },
    })
    run.partial({
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'text', text: 'Draft two' },
    })
    expect(run.collector.result().content).toBe('Checking the files.\n\nDraft one\n\nDraft two')
    run.success('Authoritative final')
    expect(run.collector.result()).toMatchObject({
      content: 'Checking the files.\n\nAuthoritative final',
      messages: [
        { id: 'commentary:0', content: 'Checking the files.' },
        { id: 'answer:1', content: 'Authoritative final' },
      ],
      reasoning: [{ id: 'answer:0', content: 'Separate reasoning' }],
    })
    expect(run.events).not.toContainEqual(
      expect.objectContaining({ type: 'reasoning', content: 'Authoritative final' }),
    )
  })

  it('keeps text streaming after a completed earlier block and does not duplicate matching final text', () => {
    const run = capture()
    run.partial({ type: 'message_start', message: { id: 'answer' } })
    run.partial({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: 'First' },
    })
    run.accept({
      type: 'assistant',
      message: { id: 'answer', content: [{ type: 'text', text: 'First' }] },
    })
    run.partial({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'text', text: '' },
    })
    run.partial({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'text_delta', text: 'Last' },
    })
    expect(run.collector.result().content).toBe('First\n\nLast')
    run.accept({
      type: 'assistant',
      message: { id: 'answer', content: [{ type: 'text', text: 'Last' }] },
    })
    const completed = run.events.filter((event) => event.type === 'message')
    run.success('First\n\nLast')
    expect(run.events.filter((event) => event.type === 'message')).toEqual(completed)
    expect(run.collector.result().messages).toEqual([{ id: 'answer:0', content: 'First\n\nLast' }])
  })

  it('accepts authoritative final text after a reasoning-only message independently of earlier text', () => {
    const run = capture()
    run.accept({
      type: 'assistant',
      message: { id: 'commentary', content: [{ type: 'text', text: 'Checking.' }] },
    })
    run.accept({
      type: 'assistant',
      message: { id: 'thinking', content: [{ type: 'thinking', thinking: 'Reasoning' }] },
    })
    run.success('Final')
    expect(run.collector.result()).toMatchObject({
      content: 'Checking.\n\nFinal',
      reasoning: [{ id: 'thinking:0', content: 'Reasoning' }],
    })
  })

  it.each([
    { type: 'result', subtype: 'error_max_turns', errors: ['Turn limit'], is_error: true },
    { type: 'result', subtype: 'success', result: 'Authentication failed', is_error: true },
  ])('does not complete a partial draft with result errors ($subtype)', (error) => {
    const run = capture()
    run.partial({ type: 'message_start', message: { id: 'answer' } })
    run.partial({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: 'Draft' },
    })
    expect(() => run.accept(error)).toThrow()
    expect(run.translator.completed).toBe(false)
    expect(run.events.filter((event) => event.type === 'message')).toEqual([])
    expect(run.collector.result().content).toBe('Draft')
  })

  it.each([
    { subtype: 'success', result: 'Final', is_error: false },
    { subtype: 'error_max_turns', errors: ['Turn limit'], is_error: true },
  ])('reports tokens and cost for every model of a $subtype result', (outcome) => {
    const run = capture()
    const result = {
      type: 'result',
      uuid: 'result',
      permission_denials: [],
      total_cost_usd: 0.0421,
      usage: { input_tokens: 1, output_tokens: 1 },
      modelUsage: {
        'claude-main': {
          inputTokens: 120,
          outputTokens: 300,
          thinkingTokens: 90,
          cacheReadInputTokens: 4_000,
          cacheCreationInputTokens: 500,
          costUSD: 0.04,
        },
        'claude-small': {
          inputTokens: 30,
          outputTokens: 10,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.0021,
        },
      },
      ...outcome,
    }
    if (outcome.is_error) expect(() => run.accept(result)).toThrow('Turn limit')
    else run.accept(result)
    expect(run.events.filter((event) => event.type === 'usage')).toEqual([
      {
        type: 'usage',
        usage: {
          inputTokens: 4_650,
          outputTokens: 310,
          cachedInputTokens: 4_000,
          reasoningTokens: 90,
          costUsd: 0.0421,
        },
      },
    ])
  })

  it('ignores callbacks after a successful final result', () => {
    const run = capture()
    run.success('Final')
    const events = [...run.events]
    run.accept({
      type: 'assistant',
      message: { id: 'late', content: [{ type: 'text', text: 'Too late' }] },
    })
    run.success('Different late result')
    expect(run.events).toEqual(events)
    expect(run.collector.result().content).toBe('Final')
  })

  it('does not invent reasoning for redacted thinking or SDK tool requests', () => {
    const collector = new AgentResultCollector()
    const translator = new ClaudeEvents((event) => collector.event(event))
    translator.accept(
      frame({
        type: 'assistant',
        message: {
          id: 'answer',
          content: [
            { type: 'redacted_thinking', data: 'opaque' },
            { type: 'tool_use', name: 'x' },
          ],
        },
      }),
    )
    translator.accept(
      frame({
        type: 'assistant',
        parent_tool_use_id: 'child',
        message: { id: 'child', content: [{ type: 'text', text: 'not main output' }] },
      }),
    )
    expect(collector.result()).toMatchObject({ messages: [], reasoning: [] })
  })

  it('accepts a genuine SDK final result when no assistant text frames were emitted', () => {
    const collector = new AgentResultCollector()
    const translator = new ClaudeEvents((event) => collector.event(event))
    translator.accept(
      frame({
        type: 'result',
        subtype: 'success',
        result: 'Final',
        uuid: 'result',
        is_error: false,
        permission_denials: [],
      }),
    )
    expect(collector.result().content).toBe('Final')
    expect(translator.completed).toBe(true)
  })

  it.each([
    { type: 'result', subtype: 'error_max_turns', errors: ['Turn limit'], is_error: true },
    { type: 'result', subtype: 'success', result: 'Authentication failed', is_error: true },
    {
      type: 'assistant',
      error: 'authentication_failed',
      message: { content: [{ type: 'text', text: 'Login required' }] },
    },
    { type: 'system', subtype: 'init', mcp_servers: [{ name: 'cohort', status: 'failed' }] },
  ])('fails closed for an SDK error ($type/$subtype)', (message) => {
    expect(() => new ClaudeEvents(() => {}).accept(frame(message))).toThrow()
  })
})
