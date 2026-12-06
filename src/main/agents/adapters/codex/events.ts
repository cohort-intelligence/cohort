import { z } from 'zod'
import { usageOf } from '../../../../shared/usage'
import type { AgentEvent } from '../../runtime/interfaces/events'
import type { CodexMessage } from './client'
import { InterruptedRun } from '../../runtime/errors'

const contextSchema = z.object({ threadId: z.string(), turnId: z.string() })
const deltaSchema = contextSchema.extend({
  itemId: z.string(),
  delta: z.string(),
  summaryIndex: z.number().int().nonnegative().optional(),
  contentIndex: z.number().int().nonnegative().optional(),
})
const itemSchema = z.object({ id: z.string(), type: z.string() }).passthrough()
const messageSchema = z.object({
  id: z.string(),
  type: z.literal('agentMessage'),
  text: z.string(),
})
const reasoningSchema = z.object({
  id: z.string(),
  type: z.literal('reasoning'),
  summary: z.array(z.string()),
  content: z.array(z.string()),
})
const turnSchema = z.object({
  id: z.string(),
  status: z.enum(['inProgress', 'completed', 'interrupted', 'failed']),
  items: z.array(itemSchema).optional(),
  error: z.object({ message: z.string() }).nullable(),
})

const tokenCount = z.number().int().nonnegative()
const tokenUsageSchema = contextSchema.extend({
  tokenUsage: z.object({
    total: z.object({
      inputTokens: tokenCount,
      cachedInputTokens: tokenCount,
      outputTokens: tokenCount,
      reasoningOutputTokens: tokenCount,
    }),
  }),
})
type TokenTotals = z.infer<typeof tokenUsageSchema>['tokenUsage']['total']

export class CodexEvents {
  completed = false
  private reported: TokenTotals = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  }

  constructor(
    private readonly threadId: string,
    private readonly turnId: string,
    private readonly emit: (event: AgentEvent) => void,
  ) {}

  accept(message: CodexMessage): void {
    if (this.completed) throw new Error('Codex emitted an event after the final turn result.')
    switch (message.method) {
      case 'item/agentMessage/delta':
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const delta = deltaSchema.parse(message.params)
        this.context(delta)
        this.emit({ type: 'runtime_activity' })
        if (message.method === 'item/agentMessage/delta')
          this.emit({ type: 'delta', id: delta.itemId, content: delta.delta })
        else {
          const summary = message.method === 'item/reasoning/summaryTextDelta'
          const index = summary ? delta.summaryIndex : delta.contentIndex
          if (index === undefined) throw new Error('Codex reasoning delta has no part index.')
          this.emit({
            type: 'reasoning_delta',
            id: `${delta.itemId}:${summary ? 'summary' : 'content'}:${index}`,
            content: delta.delta,
          })
        }
        break
      }
      case 'item/started':
      case 'item/completed': {
        const event = contextSchema.extend({ item: itemSchema }).parse(message.params)
        this.context(event)
        this.emit({ type: 'runtime_activity' })
        if (message.method === 'item/completed') this.item(event.item)
        else if (
          !['userMessage', 'agentMessage', 'reasoning', 'dynamicToolCall'].includes(event.item.type)
        )
          this.item(event.item)
        break
      }
      case 'turn/started':
      case 'turn/completed': {
        const event = z.object({ threadId: z.string(), turn: turnSchema }).parse(message.params)
        this.context({ threadId: event.threadId, turnId: event.turn.id })
        this.emit({ type: 'runtime_activity' })
        if (message.method === 'turn/started') break
        if (event.turn.status === 'interrupted') throw new InterruptedRun()
        if (event.turn.status !== 'completed' || event.turn.error)
          throw new Error(event.turn.error?.message ?? 'Codex ended without a completed turn.')
        for (const item of event.turn.items ?? []) this.item(item)
        this.completed = true
        break
      }
      case 'error': {
        const event = contextSchema
          .extend({ error: z.object({ message: z.string() }), willRetry: z.boolean() })
          .parse(message.params)
        this.context(event)
        if (!event.willRetry) throw new Error(event.error.message)
        this.emit({
          type: 'activity',
          id: `codex:${this.turnId}:retry`,
          label: 'Codex reconnecting',
          detail: event.error.message,
          status: 'running',
        })
        break
      }
      case 'thread/tokenUsage/updated': {
        this.foreign(message.params)
        // Accounting must never fail a turn, so an unexpected shape is only skipped.
        const event = tokenUsageSchema.safeParse(message.params)
        if (event.success) this.usage(event.data.tokenUsage.total)
        break
      }
      default:
        this.foreign(message.params)
    }
  }

  private foreign(params: unknown): void {
    const context = z
      .object({ threadId: z.string().optional(), turnId: z.string().optional() })
      .safeParse(params)
    if (context.success) {
      if (context.data.threadId && context.data.threadId !== this.threadId)
        throw new Error('Codex emitted an event for another thread.')
      if (context.data.turnId && context.data.turnId !== this.turnId)
        throw new Error('Codex emitted an event for another turn.')
    }
  }

  private usage(total: TokenTotals): void {
    // Codex repeats the running total of the thread, which Cohort starts per invocation.
    const since = (key: keyof TokenTotals) => Math.max(0, total[key] - this.reported[key])
    const usage = usageOf({
      inputTokens: since('inputTokens'),
      outputTokens: since('outputTokens'),
      cachedInputTokens: since('cachedInputTokens'),
      reasoningTokens: since('reasoningOutputTokens'),
    })
    this.reported = total
    if (usage) this.emit({ type: 'usage', usage })
  }

  private context(context: { threadId: string; turnId: string }): void {
    if (context.threadId !== this.threadId || context.turnId !== this.turnId)
      throw new Error('Codex emitted an event outside the active turn.')
  }

  private item(input: z.infer<typeof itemSchema>): void {
    if (input.type === 'agentMessage') {
      const item = messageSchema.parse(input)
      this.emit({ type: 'message', id: item.id, content: item.text })
    } else if (input.type === 'reasoning') {
      const item = reasoningSchema.parse(input)
      for (const [kind, parts] of [
        ['summary', item.summary],
        ['content', item.content],
      ] as const)
        for (const [index, content] of parts.entries())
          this.emit({ type: 'reasoning', id: `${item.id}:${kind}:${index}`, content })
    } else if (input.type !== 'userMessage' && input.type !== 'dynamicToolCall') {
      this.emit({
        type: 'activity',
        id: input.id,
        label: input.type,
        detail: 'Native Codex operations are disabled. Use Cohort host tools.',
        status: 'denied',
      })
      throw new Error(`Codex attempted an unmanaged native operation: ${input.type}.`)
    }
  }
}
