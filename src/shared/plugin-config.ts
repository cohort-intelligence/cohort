import { z } from 'zod'
import {
  mcpPluginSchema,
  PLUGIN_LIBRARY_LIMIT,
  pluginCredentialsSchema,
  type McpPlugin,
} from './plugin-library'

const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/
const serverSchema = z
  .object({
    type: z.enum(['stdio', 'http', 'streamable-http']).optional(),
    transport: z.enum(['stdio', 'http', 'streamable-http']).optional(),
    command: z.string().optional(),
    args: z.array(z.string()).max(100).optional(),
    cwd: z.string().trim().min(1).max(4096).optional(),
    url: z.string().optional(),
    env: z.record(z.string().regex(environmentName), z.string()).optional(),
    environment: z.array(z.string().regex(environmentName)).max(100).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    headerEnvironment: z.record(z.string(), z.string().regex(environmentName)).optional(),
    headerPrefixes: z.record(z.string(), z.enum(['Bearer ', 'Basic '])).optional(),
    disabled: z.boolean().optional(),
  })
  .strict()

export interface McpImportDraft {
  plugin: McpPlugin
  credentials: Record<string, string>
}

export function parseMcpConfiguration(content: string): McpImportDraft[] {
  if (content.length > 256_000) throw new Error('MCP configuration is limited to 256 KB.')
  let input: unknown
  try {
    input = JSON.parse(content)
  } catch {
    throw new Error('Paste valid JSON: an MCP server or an object containing mcpServers.')
  }
  const object = z.record(z.string(), z.unknown()).safeParse(input)
  if (!object.success) throw new Error('MCP configuration must be a JSON object.')
  let servers: Record<string, unknown>
  if ('mcpServers' in object.data) {
    const container = z
      .object({ mcpServers: z.record(z.string().min(1).max(80), z.unknown()) })
      .strict()
      .safeParse(object.data)
    if (!container.success)
      throw new Error('Use an object containing only mcpServers; other settings are not imported.')
    servers = container.data.mcpServers
  } else {
    servers = { 'Third-party tools': object.data }
  }
  const entries = Object.entries(servers)
  if (!entries.length || entries.length > PLUGIN_LIBRARY_LIMIT)
    throw new Error(`Import between 1 and ${PLUGIN_LIBRARY_LIMIT} MCP servers at a time.`)
  return entries.map(([name, value]) => parseMcpServer(name, value))
}

export function parseMcpServer(name: string, value: unknown): McpImportDraft {
  const parsed = serverSchema.safeParse(value)
  if (!parsed.success)
    throw new Error(
      `${name}: unsupported MCP configuration. Use stdio or HTTP, string arguments, env, and headers. SSE and unknown fields are not supported.`,
    )
  const server = parsed.data
  const type = server.type ?? server.transport ?? (server.url ? 'http' : 'stdio')
  const http = type !== 'stdio'
  if (
    (http &&
      (server.command || server.args?.length || server.cwd || server.env || server.environment)) ||
    (!http &&
      (server.url || server.headers || server.headerEnvironment || server.headerPrefixes)) ||
    (server.type && server.transport && server.type !== server.transport)
  )
    throw new Error(`${name}: do not mix local-process and HTTP configuration.`)
  const credentials: Record<string, string> = {}
  const environment = new Set(server.environment ?? [])
  const environmentAliases: Record<string, string> = {}
  for (const [key, value] of Object.entries(server.env ?? {})) {
    environment.add(key)
    const reference = /^\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)
    if (reference) {
      if (reference[1] !== key) environmentAliases[key] = reference[1]!
    } else {
      if (value.includes('${'))
        throw new Error(`${name}: compound or defaulted environment references are not supported.`)
      if (value) credentials[key] = value
    }
  }
  const headerEnvironment = { ...server.headerEnvironment }
  const headerPrefixes = { ...server.headerPrefixes }
  for (const [header, value] of Object.entries(server.headers ?? {})) {
    if (headerEnvironment[header])
      throw new Error(`${name}: ${header} has both a value and an environment reference.`)
    const reference = /^(Bearer |Basic )?\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)
    const key =
      reference?.[2] ?? `COHORT_PLUGIN_${header.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`
    if (headerEnvironment[header] || Object.values(headerEnvironment).includes(key))
      throw new Error(`${name}: header credential references must not collide.`)
    headerEnvironment[header] = key
    if (reference?.[1]) headerPrefixes[header] = reference[1] === 'Bearer ' ? 'Bearer ' : 'Basic '
    if (!reference && value.includes('${'))
      throw new Error(`${name}: this HTTP header expression cannot be imported safely.`)
    if (!reference && value) credentials[key] = value
  }
  const plugin = mcpPluginSchema.safeParse({
    id: crypto.randomUUID(),
    name,
    type: 'mcp',
    enabled: !server.disabled,
    transport: http ? 'http' : 'stdio',
    command: server.command ?? '',
    args: server.args ?? [],
    ...(server.cwd ? { cwd: server.cwd } : {}),
    url: server.url ?? '',
    environment: [...environment],
    ...(Object.keys(environmentAliases).length ? { environmentAliases } : {}),
    ...(http ? { headerEnvironment } : {}),
    ...(Object.keys(headerPrefixes).length ? { headerPrefixes } : {}),
  })
  if (!plugin.success)
    throw new Error(`${name}: ${plugin.error.issues.map((issue) => issue.message).join(' ')}`)
  return { plugin: plugin.data, credentials: pluginCredentialsSchema.parse(credentials) }
}
