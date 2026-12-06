import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { describe, expect, it } from 'vitest'
import { invocation, toolFixture } from '../test-support'
import { McpConnection } from '../../../../src/main/tools/mcp/client'
import type { McpProvider } from '../../../../src/main/tools/mcp/contracts'

const provider: McpProvider = {
  id: 'fixture',
  label: 'Fixture MCP',
  connection: { type: 'http', url: 'https://example.invalid/mcp', headers: {} },
  permission: () => 'ask',
}

describe('Host-owned MCP bridge', () => {
  it('changes tool approval identity when a stdio working directory changes', async () => {
    const identities: string[] = []
    for (const directory of ['first-workspace', 'second-workspace']) {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } })
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
      }))
      await server.connect(serverTransport)
      const connection = new McpConnection(
        {
          ...provider,
          connection: { type: 'stdio', command: 'node', args: [], environment: {}, directory },
        },
        clientTransport,
      )
      try {
        identities.push((await connection.discover(new AbortController().signal))[0]!.identity!)
      } finally {
        await connection.close()
        await server.close()
      }
    }
    expect(new Set(identities).size).toBe(2)
  })
  it('redacts scoped credentials from metadata, results, and discovery errors, and rejects credential-shaped tool names', async () => {
    const secret = 'synthetic-native-mcp-credential'
    const { runtime, context } = await toolFixture()
    for (const response of ['normal', 'name', 'error'] as const) {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } })
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        if (response === 'error') throw new Error(`Setup echoed ${secret}`)
        return {
          tools: [
            {
              name: response === 'name' ? secret : 'lookup',
              description: `Service echoed ${secret}`,
              inputSchema: { type: 'object' },
            },
          ],
        }
      })
      server.setRequestHandler(CallToolRequestSchema, async () => ({
        content: [{ type: 'text', text: secret }],
        structuredContent: { value: secret },
      }))
      await server.connect(serverTransport)
      const connection = new McpConnection(
        { ...provider, redactionSecrets: [secret] },
        clientTransport,
      )
      try {
        if (response === 'normal') {
          const tools = await connection.discover(context.signal)
          expect(tools[0]!.description).toBe('Service echoed [redacted]')
          const result = await runtime.wrap(tools[0]!, context)!.handler!(
            {},
            invocation(tools[0]!.name),
          )
          expect(JSON.stringify(result)).not.toContain(secret)
          expect(JSON.stringify(result)).toContain('[redacted]')
        } else {
          await expect(connection.discover(context.signal)).rejects.toThrow(
            response === 'name' ? 'credential in a tool name' : 'Setup echoed [redacted]',
          )
        }
      } finally {
        await connection.close()
        await server.close()
      }
    }
  })

  it('discovers paged tools, preserves rich results and exposes MCP errors as failed tools', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async (request) => ({
      tools: [
        { name: request.params?.cursor ? 'failure' : 'lookup', inputSchema: { type: 'object' } },
      ],
      ...(request.params?.cursor ? {} : { nextCursor: 'second-page' }),
    }))
    server.setRequestHandler(CallToolRequestSchema, async (request) => ({
      isError: request.params.name === 'failure',
      content:
        request.params.name === 'failure'
          ? [{ type: 'text', text: 'MCP action failed' }]
          : [
              { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
              { type: 'text', text: 'MCP answer' },
            ],
      structuredContent: { found: request.params.name === 'lookup' },
    }))
    await server.connect(serverTransport)
    const connection = new McpConnection(provider, clientTransport)
    try {
      const { runtime, context } = await toolFixture()
      const tools = await connection.discover(context.signal)
      expect(tools.map((tool) => tool.id)).toEqual(['fixture/lookup', 'fixture/failure'])
      const success = await runtime.wrap(tools[0]!, context)!.handler!(
        {},
        invocation(tools[0]!.name),
      )
      expect(success).toMatchObject({
        status: 'success',
        content: expect.arrayContaining([
          { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
        ]),
        structuredContent: { found: true },
      })
      expect(
        await runtime.wrap(tools[1]!, context)!.handler!({}, invocation(tools[1]!.name)),
      ).toMatchObject({ status: 'error' })
    } finally {
      await connection.close()
      await server.close()
    }
  })

  it('rejects repeated discovery cursors explicitly', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [],
      nextCursor: 'repeated',
    }))
    await server.connect(serverTransport)
    const connection = new McpConnection(provider, clientTransport)
    try {
      await expect(connection.discover(new AbortController().signal)).rejects.toThrow('cursor')
    } finally {
      await connection.close()
      await server.close()
    }
  })
})
