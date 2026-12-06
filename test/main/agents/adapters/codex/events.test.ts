import { describe, expect, it } from 'vitest'
import { CodexEvents } from '../../../../../src/main/agents/adapters/codex/events'
import { AgentResultCollector } from '../../../../../src/main/agents/runtime/result'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'

function fixture() {
  const collector = new AgentResultCollector()
  const events: AgentEvent[] = []
  const parser = new CodexEvents('thread', 'turn', (event) => {
    collector.event(event)
    events.push(event)
  })
  const send = (method: string, params: Record<string, unknown>) =>
    parser.accept({ method, params: { threadId: 'thread', turnId: 'turn', ...params } })
  return { parser, collector, events, send }
}
describe('Codex protocol events', () => {
  it('collects text and reasoning deltas once, with authoritative item and turn completion', () => {
    const f = fixture()
    f.send('item/agentMessage/delta', { itemId: 'answer', delta: 'Final ' })
    f.send('item/agentMessage/delta', { itemId: 'answer', delta: 'answer' })
    f.send('item/reasoning/summaryTextDelta', {
      itemId: 'thought',
      summaryIndex: 0,
      delta: 'Summary.',
    })
    f.send('item/reasoning/textDelta', {
      itemId: 'thought',
      contentIndex: 0,
      delta: 'Detailed reasoning.',
    })
    f.send('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Final answer' } })
    f.send('item/completed', {
      item: {
        type: 'reasoning',
        id: 'thought',
        summary: ['Summary.'],
        content: ['Detailed reasoning.'],
      },
    })
    f.send('turn/completed', {
      turn: {
        id: 'turn',
        status: 'completed',
        error: null,
        items: [{ type: 'agentMessage', id: 'answer', text: 'Final answer' }],
      },
    })
    expect(f.parser.completed).toBe(true)
    expect(f.collector.result()).toMatchObject({
      content: 'Final answer',
      reasoning: [
        { id: 'thought:summary:0', content: 'Summary.' },
        { id: 'thought:content:0', content: 'Detailed reasoning.' },
      ],
    })
  })

  it('surfaces transient retries without poisoning a later successful result', () => {
    const f = fixture()
    f.send('error', { error: { message: 'Temporary provider failure.' }, willRetry: true })
    f.send('turn/completed', {
      turn: {
        id: 'turn',
        status: 'completed',
        error: null,
        items: [{ type: 'agentMessage', id: 'answer', text: 'Done' }],
      },
    })
    expect(f.collector.result().content).toBe('Done')
    expect(f.events).toContainEqual(
      expect.objectContaining({ type: 'activity', label: 'Codex reconnecting' }),
    )
  })

  it('reports each increase of the running thread total once and never fails a turn over accounting', () => {
    const f = fixture()
    const total = (inputTokens: number, outputTokens: number) => ({
      tokenUsage: {
        total: {
          totalTokens: inputTokens + outputTokens,
          inputTokens,
          cachedInputTokens: inputTokens === 900 ? 0 : 800,
          cacheWriteInputTokens: 0,
          outputTokens,
          reasoningOutputTokens: outputTokens / 2,
        },
        last: {},
        modelContextWindow: null,
      },
    })
    f.send('thread/tokenUsage/updated', total(900, 40))
    f.send('thread/tokenUsage/updated', total(900, 40))
    f.send('thread/tokenUsage/updated', total(2_100, 100))
    f.send('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 'many' } } })
    f.send('thread/tokenUsage/updated', {})
    expect(f.events.filter((event) => event.type === 'usage')).toEqual([
      { type: 'usage', usage: { inputTokens: 900, outputTokens: 40, reasoningTokens: 20 } },
      {
        type: 'usage',
        usage: {
          inputTokens: 1_200,
          outputTokens: 60,
          cachedInputTokens: 800,
          reasoningTokens: 30,
        },
      },
    ])
    expect(() =>
      f.send('thread/tokenUsage/updated', { ...total(1, 1), threadId: 'other' }),
    ).toThrow('another thread')
    f.send('turn/completed', {
      turn: {
        id: 'turn',
        status: 'completed',
        error: null,
        items: [{ type: 'agentMessage', id: 'answer', text: 'Done' }],
      },
    })
    expect(f.collector.result().content).toBe('Done')
  })

  it('rejects failed, interrupted, wrong-context, malformed and premature success events', () => {
    expect(() =>
      fixture().send('turn/completed', {
        turn: { id: 'turn', status: 'failed', error: { message: 'Provider failed.' } },
      }),
    ).toThrow('Provider failed')
    expect(() =>
      fixture().send('turn/completed', {
        turn: { id: 'turn', status: 'interrupted', error: null },
      }),
    ).toThrow('Stopped')
    expect(() =>
      fixture().send('turn/completed', { turn: { id: 'turn', status: 'inProgress', error: null } }),
    ).toThrow('completed turn')
    expect(() =>
      fixture().send('item/agentMessage/delta', {
        itemId: 'answer',
        delta: 'Secret',
        threadId: 'other',
      }),
    ).toThrow('active turn')
    expect(() => fixture().send('thread/status/changed', { threadId: 'other' })).toThrow(
      'another thread',
    )
    expect(() => fixture().send('item/agentMessage/delta', { itemId: 'answer' })).toThrow()
    expect(() =>
      fixture().send('error', { error: { message: 'No retry.' }, willRetry: false }),
    ).toThrow('No retry')
  })

  it.each(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'collabAgentToolCall'])(
    'fails closed for unmanaged native item %s',
    (type) => {
      const f = fixture()
      expect(() => f.send('item/completed', { item: { type, id: 'native-item' } })).toThrow(
        'unmanaged native operation',
      )
      expect(f.events).toContainEqual(
        expect.objectContaining({ type: 'activity', status: 'denied' }),
      )
    },
  )
})
