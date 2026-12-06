import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { errorMessage } from '../../../shared/contracts'
import { InterruptedRun } from '../../agents/runtime/errors'
import type { ManagedTool, ToolResult } from '../interfaces'
import { redactToolText, ToolFailure } from '../errors'
import { ToolTextRedactor, withRedactionSecrets } from '../redaction'
import type { McpProvider } from './contracts'
import { classifyMcpFetch, diagnoseMcpFailure, McpRequestFailure } from './failure'

export class McpConnection {
  private readonly client = new Client(
    { name: 'cohort-tools', version: '1.0.0' },
    { capabilities: {} },
  )
  private stderr = ''
  private readonly stderrRedactor: ToolTextRedactor
  private readonly transport: Transport
  private readonly identity: string

  constructor(
    private readonly provider: McpProvider,
    transport?: Transport,
    redirect?: 'error',
  ) {
    this.stderrRedactor = new ToolTextRedactor(provider.redactionSecrets)
    const connection = provider.connection
    const source =
      connection.type === 'stdio'
        ? {
            type: connection.type,
            command: connection.command,
            args: connection.args,
            environment: connection.environment,
            directory: connection.directory,
          }
        : connection
    this.identity = createHash('sha256').update(JSON.stringify(source)).digest('hex')
    this.transport =
      transport ??
      (connection.type === 'http'
        ? new StreamableHTTPClientTransport(new URL(connection.url), {
            requestInit: { headers: connection.headers, redirect },
            ...(provider.plugin ? { fetch: classifyMcpFetch } : {}),
          })
        : new StdioClientTransport({
            command: connection.command,
            args: connection.args,
            env: connection.environment,
            cwd: connection.directory,
            stderr: 'pipe',
            maxBufferSize: 20 * 1024 * 1024,
          }))
    if (this.transport instanceof StdioClientTransport) {
      this.transport.stderr?.on('data', (chunk: Buffer | string) => {
        this.stderr = (this.stderr + this.stderrRedactor.append(String(chunk))).slice(-8_000)
      })
    }
  }

  get serverVersion(): string | undefined {
    const version = this.client.getServerVersion()?.version
    return version && this.redact(version) === version ? version : undefined
  }

  async discover(signal: AbortSignal): Promise<ManagedTool[]> {
    try {
      await this.client.connect(this.transport, { signal, timeout: 30_000 })
      const tools: ManagedTool[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await this.client.listTools(cursor ? { cursor } : {}, {
          signal,
          timeout: 30_000,
        })
        for (const tool of page.tools) {
          if (this.redact(tool.name) !== tool.name)
            throw new Error('MCP server included a credential in a tool name.')
          const id = `${this.provider.id}/${tool.name}`
          const alias = `${this.provider.id}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, '_')
          const name =
            alias.length <= 64
              ? alias
              : `${alias.slice(0, 47)}_${createHash('sha256').update(id).digest('hex').slice(0, 16)}`
          tools.push({
            id,
            name,
            provider: this.provider.label,
            identity: this.identity,
            description: this.redact(tool.description ?? `${this.provider.label}: ${tool.name}`),
            parameters: tool.inputSchema,
            defaultPermission: this.provider.permission(tool.name),
            redactionSecrets: this.provider.redactionSecrets,
            execute: async (args, context): Promise<ToolResult> => {
              if (typeof args !== 'object' || args === null || Array.isArray(args))
                throw new ToolFailure(
                  'MCP tool arguments must be a JSON object.',
                  'TOOL_ARGUMENTS_INVALID',
                )
              const plugin = this.provider.plugin
              const report = (kind: 'tool-error' | McpRequestFailure['kind']) => {
                if (plugin && !context.signal.aborted && id.length <= 320)
                  context.reportMcpIssue?.({
                    ...plugin,
                    kind,
                    tool: { id, name: tool.name.slice(0, 256) },
                  })
              }
              try {
                const result = CallToolResultSchema.parse(
                  await this.client.callTool(
                    { name: tool.name, arguments: Object.fromEntries(Object.entries(args)) },
                    CallToolResultSchema,
                    { signal: context.signal, timeout: 120_000 },
                  ),
                )
                if (result.isError) report('tool-error')
                return {
                  type: 'tool_result',
                  status: result.isError ? 'error' : 'success',
                  content: result.content,
                  structuredContent: result.structuredContent,
                }
              } catch (error) {
                report(diagnoseMcpFailure(error) ?? 'tool-error')
                throw error
              }
            },
          })
        }
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor))
          throw new Error('MCP server repeated a tool-list cursor.')
        if (cursor) cursors.add(cursor)
        if (tools.length > 512) throw new Error('MCP server exceeded the tool discovery limit.')
      } while (cursor)
      if (new Set(tools.map((tool) => tool.name)).size !== tools.length)
        throw new Error('MCP server advertised duplicate tool names.')
      return tools
    } catch (error) {
      if (signal.aborted) throw new InterruptedRun()
      if (error instanceof McpRequestFailure) throw error
      const diagnosis = diagnoseMcpFailure(error)
      if (this.provider.plugin && diagnosis) throw new McpRequestFailure(diagnosis)
      this.stderr = (this.stderr + this.stderrRedactor.append('', true)).slice(-8_000)
      throw new Error(this.redact(`${errorMessage(error)}${this.stderr ? `\n${this.stderr}` : ''}`))
    }
  }

  private redact(text: string): string {
    return withRedactionSecrets(this.provider.redactionSecrets ?? [], () => redactToolText(text))
  }

  async close(): Promise<void> {
    const failures: string[] = []
    if (this.transport instanceof StreamableHTTPClientTransport) {
      try {
        await this.transport.terminateSession()
      } catch (error) {
        // An authorization failure may prevent server-side termination, but the
        // client still closes locally and keeps the original actionable error.
        if (!(error instanceof McpRequestFailure)) failures.push(this.redact(errorMessage(error)))
      }
    }
    try {
      await this.client.close()
    } catch (error) {
      failures.push(this.redact(errorMessage(error)))
    }
    if (failures.length) throw new ToolFailure(failures.join('\n'), 'MCP_CLEANUP_FAILED')
  }
}
