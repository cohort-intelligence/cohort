import { createServer, type IncomingHttpHeaders } from 'node:http'
import { errorMessage } from '../../src/shared/contracts'
import { z } from 'zod'

const requestSchema = z
  .object({
    model: z.string(),
    input: z.array(z.unknown()),
    tools: z.array(z.object({ type: z.string(), name: z.string().optional() }).passthrough()),
    reasoning: z.object({ effort: z.string().optional() }).optional(),
  })
  .passthrough()
const chatRequestSchema = z
  .object({
    model: z.string(),
    messages: z.array(z.unknown()),
    tools: z
      .array(
        z
          .object({
            type: z.string(),
            function: z.object({ name: z.string() }).passthrough(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough()
export type CodexResponseRequest = z.infer<typeof requestSchema> & { headers: IncomingHttpHeaders }
export type CodexResponseItem =
  | { type: 'function_call'; id: string; call_id: string; name: string; arguments: string }
  | { type: 'custom_tool_call'; id: string; call_id: string; name: string; input: string }
  | {
      type: 'message'
      id: string
      role: 'assistant'
      content: { type: 'output_text'; text: string; annotations: [] }[]
    }
  | { type: 'reasoning'; id: string; summary: { type: 'summary_text'; text: string }[] }

export function codexResponse(text = 'Codex completed the requested work.'): CodexResponseItem {
  return {
    type: 'message',
    id: 'codex-answer',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

export async function codexServer(
  output: (
    request: CodexResponseRequest,
    index: number,
  ) => CodexResponseItem[] | Promise<CodexResponseItem[]> = () => [codexResponse()],
  models: { id: string; name: string }[] = [{ id: 'gpt-5.3-codex', name: 'Codex fixture model' }],
) {
  const requests: CodexResponseRequest[] = []
  const errors: unknown[] = []
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: models }))
        return
      }
      const chat = request.url === '/v1/chat/completions'
      if (request.method !== 'POST' || (!chat && request.url !== '/v1/responses'))
        throw new Error(`Unexpected Codex request: ${request.method} ${request.url}`)
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const chatBody = chat ? chatRequestSchema.parse(value) : undefined
      const body = requestSchema.parse(
        chatBody
          ? {
              ...chatBody,
              input: chatBody.messages,
              tools: chatBody.tools.map((tool) => ({ type: tool.type, ...tool.function })),
            }
          : value,
      )
      const received = { ...body, headers: request.headers }
      requests.push(received)
      const items = await output(received, requests.length)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (chat) {
        const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) =>
          response.write(
            `data: ${JSON.stringify({
              id: `response-${requests.length}`,
              object: 'chat.completion.chunk',
              created: 0,
              model: body.model,
              choices: [{ index: 0, delta, finish_reason: finishReason }],
            })}\n\n`,
          )
        chunk({ role: 'assistant' })
        for (const item of items) {
          if (item.type === 'message')
            chunk({ content: item.content.map((part) => part.text).join('') })
          else if (item.type === 'function_call')
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: item.call_id,
                  type: 'function',
                  function: { name: item.name, arguments: item.arguments },
                },
              ],
            })
          else throw new Error(`Unsupported Chat fixture item: ${item.type}`)
        }
        chunk({}, items.some((item) => item.type === 'function_call') ? 'tool_calls' : 'stop')
        response.end('data: [DONE]\n\n')
        return
      }
      const event = (type: string, value: Record<string, unknown>) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
      event('response.created', {
        response: { id: `response-${requests.length}`, status: 'in_progress', output: [] },
      })
      for (const [output_index, item] of items.entries()) {
        event('response.output_item.added', {
          output_index,
          item:
            item.type === 'message'
              ? { ...item, content: [] }
              : item.type === 'reasoning'
                ? { ...item, summary: [] }
                : item.type === 'function_call'
                  ? { ...item, arguments: '' }
                  : item,
        })
        if (item.type === 'function_call') {
          event('response.function_call_arguments.delta', {
            item_id: item.id,
            output_index,
            delta: item.arguments,
          })
          event('response.function_call_arguments.done', {
            item_id: item.id,
            output_index,
            arguments: item.arguments,
          })
        }
        if (item.type === 'message') {
          for (const [content_index, part] of item.content.entries()) {
            event('response.content_part.added', {
              item_id: item.id,
              output_index,
              content_index,
              part: { type: 'output_text', text: '', annotations: [] },
            })
            event('response.output_text.delta', {
              item_id: item.id,
              output_index,
              content_index,
              delta: part.text,
            })
          }
        }
        if (item.type === 'reasoning') {
          for (const [summary_index, part] of item.summary.entries()) {
            event('response.reasoning_summary_part.added', {
              item_id: item.id,
              output_index,
              summary_index,
              part: { type: 'summary_text', text: '' },
            })
            event('response.reasoning_summary_text.delta', {
              item_id: item.id,
              output_index,
              summary_index,
              delta: part.text,
            })
          }
        }
        event('response.output_item.done', { output_index, item })
      }
      event('response.completed', {
        response: {
          id: `response-${requests.length}`,
          status: 'completed',
          output: items,
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      })
      response.end()
    })().catch((error: unknown) => {
      errors.push(error)
      if (response.headersSent) response.destroy()
      else {
        response.writeHead(500)
        response.end(errorMessage(error))
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Responses fixture has no TCP port.')
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
      if (errors.length) throw new Error(errors.map(errorMessage).join('\n'))
    },
  }
}
