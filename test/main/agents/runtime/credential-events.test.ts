import { describe, expect, it } from 'vitest'
import { CredentialEvents } from '../../../../src/main/agents/runtime/credential-events'
import type { AgentEvent } from '../../../../src/main/agents/runtime/interfaces/events'

describe('credential-safe event buffers', () => {
  it('keeps completed messages authoritative and rejects events after terminal draining', () => {
    const emitted: AgentEvent[] = []
    const events = new CredentialEvents(['synthetic-key'], (event) => emitted.push(event))
    events.append({ type: 'delta', id: 'reply', content: 'Partial synthetic-' })
    events.append({ type: 'delta', id: 'reply', content: 'key' })
    events.append({ type: 'message', id: 'reply', content: 'Final synthetic-key' })
    expect(events.finish()).toEqual([])
    expect(emitted.at(-1)).toEqual({
      type: 'message',
      id: 'reply',
      content: 'Final [redacted]',
    })
    const saved = structuredClone(emitted)
    events.append({ type: 'delta', id: 'late', content: 'Late SDK output' })
    expect(emitted).toEqual(saved)
    expect(events.finish()).toEqual([])
  })
})
