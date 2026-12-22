import type { AgentEvent, AgentOutput, AgentResult, AgentWarning } from './interfaces/events'

export function completedText(
  event: Extract<AgentEvent, { type: 'message' | 'reasoning' }>,
  streamed: string,
): string {
  return event.type === 'reasoning' && !event.content.trim() ? streamed : event.content
}

export class AgentResultCollector {
  private readonly messages = new Map<string, AgentOutput>()
  private readonly reasoning = new Map<string, AgentOutput>()
  private readonly completed = new Set<string>()
  private readonly warnings: AgentWarning[] = []
  private error: string | undefined

  event(event: AgentEvent): void {
    if (event.type === 'error') this.error = event.message
    if (!['delta', 'message', 'reasoning_delta', 'reasoning'].includes(event.type)) return
    if (!('content' in event)) return
    const isReasoning = event.type === 'reasoning_delta' || event.type === 'reasoning'
    const outputs = isReasoning ? this.reasoning : this.messages
    const key = `${isReasoning ? 'reasoning' : 'message'}:${event.id}`
    const complete = event.type === 'message' || event.type === 'reasoning'
    if (!complete && this.completed.has(key)) return
    const previous = outputs.get(event.id)
    outputs.set(event.id, {
      id: event.id,
      content: complete
        ? completedText(event, previous?.content ?? '')
        : (previous?.content ?? '') + event.content,
    })
    if (complete) this.completed.add(key)
  }

  warn(warning: AgentWarning): void {
    this.warnings.push(warning)
  }

  result(): AgentResult {
    if (this.error) throw new Error(this.error)
    const messages = [...this.messages.values()]
    return {
      content: messages.map((message) => message.content).join('\n\n'),
      messages,
      reasoning: [...this.reasoning.values()],
      warnings: [...this.warnings],
    }
  }
}
