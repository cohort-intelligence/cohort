import { describe, expect, it } from 'vitest'
import { AgentResultCollector } from '../../../../src/main/agents/runtime/result'

describe('SDK-independent Agent results', () => {
  it('collects streamed messages in order and replaces deltas with authoritative complete text', () => {
    const result = new AgentResultCollector()
    result.event({ type: 'delta', id: 'first', content: 'draft ' })
    result.event({ type: 'delta', id: 'first', content: 'answer' })
    result.event({ type: 'message', id: 'first', content: 'Final answer' })
    result.event({ type: 'delta', id: 'first', content: 'late duplicate' })
    result.event({ type: 'message', id: 'second', content: 'Next step' })
    expect(result.result()).toEqual({
      content: 'Final answer\n\nNext step',
      messages: [
        { id: 'first', content: 'Final answer' },
        { id: 'second', content: 'Next step' },
      ],
      reasoning: [],
      warnings: [],
    })
  })

  it('keeps reasoning separate, including when reasoning and assistant message ids overlap', () => {
    const result = new AgentResultCollector()
    result.event({ type: 'reasoning_delta', id: 'same', content: 'Internal ' })
    result.event({ type: 'reasoning_delta', id: 'same', content: 'reasoning' })
    result.event({ type: 'reasoning', id: 'same', content: 'Complete reasoning' })
    result.event({ type: 'reasoning_delta', id: 'same', content: 'late' })
    result.event({ type: 'delta', id: 'same', content: 'Visible answer' })
    expect(result.result()).toMatchObject({
      content: 'Visible answer',
      reasoning: [{ id: 'same', content: 'Complete reasoning' }],
    })
  })

  it('returns explicit Plugin warnings for complete callers without a stream consumer', () => {
    const result = new AgentResultCollector()
    result.warn({ pluginId: 'external', message: 'Blocked by read-only policy.' })
    expect(result.result().warnings).toEqual([
      { pluginId: 'external', message: 'Blocked by read-only policy.' },
    ])
  })

  it('never returns a success-shaped result after a runtime error', () => {
    const result = new AgentResultCollector()
    result.event({ type: 'message', id: 'partial', content: 'An incomplete conclusion' })
    result.event({ type: 'error', message: 'Runtime transport failed' })
    expect(() => result.result()).toThrow('Runtime transport failed')
  })
})
