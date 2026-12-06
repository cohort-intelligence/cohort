import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { usageOf } from '../../../../shared/usage'
import type { AgentEvent } from '../../runtime/interfaces/events'

interface Block {
  index: number
  type: 'text' | 'thinking'
  content: string
  complete: boolean
}

export class ClaudeEvents {
  private messageId = ''
  private finalMessageId: string | undefined
  private readonly blocks = new Map<string, Block[]>()
  completed = false

  constructor(private readonly emit: (event: AgentEvent) => void) {}

  accept(message: SDKMessage): void {
    if (this.completed) return
    this.emit({ type: 'runtime_activity' })
    if (message.type === 'stream_event' && !message.parent_tool_use_id) {
      const event = message.event
      if (event.type === 'message_start') {
        this.messageId = event.message.id
        this.blocks.set(this.messageId, [])
      } else if (event.type === 'content_block_start') {
        const part = event.content_block
        if (part.type === 'text' || part.type === 'thinking') {
          const block: Block = {
            index: event.index,
            type: part.type,
            content: part.type === 'text' ? part.text : part.thinking,
            complete: false,
          }
          this.forMessage(this.messageId).push(block)
          if (block.content) this.output(this.messageId, block, false, block.content)
        }
      } else if (event.type === 'content_block_delta') {
        const block = this.forMessage(this.messageId).find((part) => part.index === event.index)
        const delta = event.delta
        if (block && (delta.type === 'text_delta' || delta.type === 'thinking_delta')) {
          const text = delta.type === 'text_delta' ? delta.text : delta.thinking
          block.content += text
          this.output(this.messageId, block, false, text)
        }
      } else if (
        event.type === 'message_delta' &&
        event.delta.stop_reason &&
        event.delta.stop_reason !== 'tool_use'
      )
        this.finalMessageId = this.messageId
    } else if (message.type === 'assistant' && !message.parent_tool_use_id) {
      if (message.error)
        throw new Error(
          `Claude Code ${message.error}: ${message.message.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n')}`,
        )
      this.messageId = message.message.id
      if (message.message.stop_reason && message.message.stop_reason !== 'tool_use')
        this.finalMessageId = this.messageId
      const blocks = this.forMessage(this.messageId)
      for (const [index, part] of message.message.content.entries()) {
        if (part.type !== 'text' && part.type !== 'thinking') continue
        const content = part.type === 'text' ? part.text : part.thinking
        // With partial messages enabled the SDK may deliver one completed block
        // at a time, all sharing the same API message id.
        let block =
          blocks.find(
            (entry) => !entry.complete && entry.type === part.type && entry.content === content,
          ) ??
          blocks.find((entry) => entry.type === part.type && entry.content === content) ??
          blocks.find((entry) => !entry.complete && entry.type === part.type)
        if (!block) {
          block = {
            index: blocks.length ? Math.max(...blocks.map((entry) => entry.index)) + 1 : index,
            type: part.type,
            content,
            complete: false,
          }
          blocks.push(block)
        }
        block.content = content
        block.complete = true
        this.output(message.message.id, block, true, content)
      }
    } else if (message.type === 'result') {
      // Reported before any failure below: an unsuccessful run still consumed tokens.
      this.usage(message)
      if (message.subtype !== 'success')
        throw new Error(`Claude Code ${message.subtype}: ${message.errors.join('\n')}`)
      if (message.is_error) throw new Error(message.result || 'Claude Code execution failed.')
      for (const denial of message.permission_denials)
        this.emit({
          type: 'activity',
          id: denial.tool_use_id,
          label: denial.tool_name,
          detail: 'Claude Code denied this operation. No action was executed.',
          status: 'denied',
        })
      const text = this.blocks.get(this.messageId)?.filter((block) => block.type === 'text') ?? []
      const final = this.finalMessageId === this.messageId
      const matches =
        text.map((block) => block.content).join('\n\n') === message.result ||
        (!final && text.at(-1)?.content === message.result)
      if (text.some((block) => !block.complete) || (final && text.length && !matches)) {
        this.emit({
          type: 'message',
          id: `${this.messageId}:${text[0]!.index}`,
          content: message.result,
        })
      } else if (message.result && (!text.length || !matches))
        this.emit({ type: 'message', id: message.uuid, content: message.result })
      this.completed = true
    } else if (message.type === 'system' && message.subtype === 'init') {
      const failed = message.mcp_servers.filter((server) => server.status !== 'connected')
      if (failed.length)
        throw new Error(
          `Claude Code MCP bridge failed: ${failed.map((server) => server.name).join(', ')}`,
        )
    }
  }

  private usage(message: Extract<SDKMessage, { type: 'result' }>): void {
    // Per-model totals cover every model call of this query, unlike `usage`.
    const models = Object.values(message.modelUsage ?? {})
    const sum = (read: (model: (typeof models)[number]) => number | undefined) =>
      models.reduce((total, model) => total + (read(model) ?? 0), 0)
    const usage = usageOf({
      // Anthropic counts cache reads and writes separately from fresh input.
      inputTokens: sum(
        (model) => model.inputTokens + model.cacheReadInputTokens + model.cacheCreationInputTokens,
      ),
      outputTokens: sum((model) => model.outputTokens),
      cachedInputTokens: sum((model) => model.cacheReadInputTokens),
      reasoningTokens: sum((model) => model.thinkingTokens),
      costUsd: message.total_cost_usd,
    })
    if (usage) this.emit({ type: 'usage', usage })
  }

  private forMessage(id: string): Block[] {
    if (!id) throw new Error('Claude Code emitted a content block without a message id.')
    let blocks = this.blocks.get(id)
    if (!blocks) {
      blocks = []
      this.blocks.set(id, blocks)
    }
    return blocks
  }

  private output(id: string, block: Block, complete: boolean, content: string): void {
    if (block.type === 'text') {
      const text = this.forMessage(id).filter((part) => part.type === 'text')
      // One text output per API message lets the final result replace even a
      // multi-block partial response without leaving stale streamed fragments.
      const snapshot = complete || text.some((part) => part.complete)
      const separator =
        !snapshot &&
        block !== text[0] &&
        block.content === content &&
        text.some((part) => part !== block && part.content)
          ? '\n\n'
          : ''
      this.emit({
        type: snapshot ? 'message' : 'delta',
        id: `${id}:${text[0]!.index}`,
        content: snapshot ? text.map((part) => part.content).join('\n\n') : separator + content,
      })
      return
    }
    this.emit({
      type: complete ? 'reasoning' : 'reasoning_delta',
      id: `${id}:${block.index}`,
      content,
    })
  }
}
