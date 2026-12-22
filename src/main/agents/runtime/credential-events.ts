import { ToolTextRedactor } from '../../tools/redaction'
import type { AgentEvent, AgentTextDelta } from './interfaces/events'

export class CredentialEvents {
  private readonly streams = new Map<
    string,
    { event: AgentTextDelta; redactor: ToolTextRedactor }
  >()
  private closed = false

  constructor(
    private readonly secrets: readonly string[],
    private readonly emit: (event: AgentEvent) => void,
  ) {}

  private redact(value: string): string {
    return this.secrets.reduce(
      (text, secret) => (secret ? text.replaceAll(secret, '[redacted]') : text),
      value,
    )
  }

  append(event: AgentEvent): void {
    if (this.closed) return
    if (!this.secrets.length) {
      this.emit(event)
      return
    }
    if (event.type === 'delta' || event.type === 'reasoning_delta') {
      const key = JSON.stringify([event.type, event.id])
      let stream = this.streams.get(key)
      if (!stream) {
        stream = { event, redactor: new ToolTextRedactor(this.secrets) }
        this.streams.set(key, stream)
      }
      this.emit({
        ...event,
        id: this.redact(event.id),
        content: stream.redactor.append(event.content),
      })
      return
    }
    if (event.type === 'message' || event.type === 'reasoning') {
      const key = JSON.stringify([event.type === 'message' ? 'delta' : 'reasoning_delta', event.id])
      const stream = this.streams.get(key)
      this.streams.delete(key)
      if (stream && event.type === 'reasoning' && !event.content.trim()) {
        const content = stream.redactor.append('', true)
        if (content) this.emit({ ...stream.event, id: this.redact(event.id), content })
      }
      this.emit({ ...event, id: this.redact(event.id), content: this.redact(event.content) })
    } else if (event.type === 'activity') {
      this.emit({
        ...event,
        id: this.redact(event.id),
        label: this.redact(event.label),
        detail: this.redact(event.detail),
        ...(event.toolArguments !== undefined
          ? { toolArguments: this.redact(event.toolArguments) }
          : {}),
        ...(event.toolResult !== undefined ? { toolResult: this.redact(event.toolResult) } : {}),
      })
    } else if (event.type === 'error') {
      this.emit({ ...event, message: this.redact(event.message) })
    } else this.emit(event)
  }

  finish(): AgentTextDelta[] {
    this.closed = true
    const buffered: AgentTextDelta[] = []
    for (const { event, redactor } of this.streams.values()) {
      const content = redactor.append('', true)
      if (content) buffered.push({ ...event, id: this.redact(event.id), content })
    }
    this.streams.clear()
    return buffered
  }
}
