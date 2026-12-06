import { createServer, type IncomingHttpHeaders } from 'node:http'
import { z } from 'zod'
import { errorMessage } from '../../src/shared/contracts'

const requestSchema = z
  .object({
    model: z.string(),
    stream: z.boolean().optional(),
    messages: z.array(z.unknown()),
    tools: z.array(z.object({ name: z.string() }).passthrough()).default([]),
  })
  .passthrough()
export type AnthropicMessageRequest = z.infer<typeof requestSchema> & {
  headers: IncomingHttpHeaders
}
export type AnthropicContent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export type AnthropicTraffic = {
  method: string
  path: string
  model?: string
  authorization?: string
}
// Like the services this stands in for, the model list lives outside the
// Messages path, in the OpenAI list format, and requires the bearer token.
export interface AnthropicCatalogue {
  path: string
  token: string
  models: { id: string; name?: string }[]
}

// A loopback Anthropic Messages fixture. It answers POST /v1/messages (streamed
// or not) and records every request, including paths it does not implement, so
// callers can assert exactly what a harness sent to a custom endpoint.
export async function anthropicServer(
  output: (
    request: AnthropicMessageRequest,
    index: number,
  ) => AnthropicContent[] | Promise<AnthropicContent[]> = () => [
    { type: 'text', text: 'Anthropic fixture completed the requested work.' },
  ],
  catalogue?: AnthropicCatalogue,
) {
  const requests: AnthropicMessageRequest[] = []
  const traffic: AnthropicTraffic[] = []
  const errors: unknown[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const location = new URL(request.url ?? '/', 'http://fixture.invalid')
      const path = location.pathname
      const entry: AnthropicTraffic = { method: request.method ?? '', path }
      traffic.push(entry)
      if (catalogue && request.method === 'GET' && path === catalogue.path) {
        entry.authorization = request.headers.authorization
        const authorized =
          request.headers.authorization === `Bearer ${catalogue.token}` &&
          !request.headers['x-api-key'] &&
          !location.search
        response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify(
            authorized
              ? {
                  object: 'list',
                  data: catalogue.models.map((model) => ({ object: 'model', ...model })),
                }
              : { error: { message: 'Rejected fixture credential.' } },
          ),
        )
        return
      }
      if (request.method !== 'POST' || path !== '/v1/messages') {
        const text = Buffer.concat(chunks).toString('utf8')
        const named = z.object({ model: z.string() }).safeParse(text ? JSON.parse(text) : {})
        if (named.success) entry.model = named.data.model
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: path } }),
        )
        return
      }
      const body = requestSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      entry.model = body.model
      const received = { ...body, headers: request.headers }
      requests.push(received)
      const content = await output(received, requests.length)
      const id = `msg_fixture_${requests.length}`
      const stopReason = content.some((item) => item.type === 'tool_use') ? 'tool_use' : 'end_turn'
      const usage = { input_tokens: 1, output_tokens: 1 }
      if (!body.stream) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            id,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content,
            stop_reason: stopReason,
            stop_sequence: null,
            usage,
          }),
        )
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (type: string, value: Record<string, unknown>) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
      event('message_start', {
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      })
      for (const [index, item] of content.entries()) {
        event('content_block_start', {
          index,
          content_block: item.type === 'text' ? { type: 'text', text: '' } : { ...item, input: {} },
        })
        event('content_block_delta', {
          index,
          delta:
            item.type === 'text'
              ? { type: 'text_delta', text: item.text }
              : { type: 'input_json_delta', partial_json: JSON.stringify(item.input) },
        })
        event('content_block_stop', { index })
      }
      event('message_delta', {
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: 1 },
      })
      event('message_stop', {})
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
  if (!address || typeof address === 'string') throw new Error('Anthropic fixture has no TCP port.')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    traffic,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
      if (errors.length) throw new Error(errors.map(errorMessage).join('\n'))
    },
  }
}
