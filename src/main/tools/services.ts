import { z } from 'zod'
import { errorMessage, pluginSchema } from '../../shared/contracts'
import type { Plugin } from '../../shared/contracts'
import { BUILTIN_TOOL } from '../../shared/host-tool-names'
import { pluginVersionSchema, type McpPlugin } from '../../shared/plugin-library'
import type { ToolCatalogEntry, ToolSettings } from '../../shared/tool-settings'
import { InterruptedRun } from '../agents/runtime/errors'
import { defineAgentTool } from '../agents/runtime/define-tool'
import type { AgentWarning } from '../agents/runtime/interfaces/events'
import { StoragePaths } from '../storage/paths'
import { toolError } from './errors'
import type { ManagedTool, ToolHooks } from './interfaces'
import { McpConnection } from './mcp/client'
import { diagnoseMcpFailure } from './mcp/failure'
import { mcpConnectionBinding } from '../plugins/plugin-connection'
import type { McpProvider } from './mcp/contracts'
import { builtinMcp } from './mcp/builtins'
import { pluginProvider, pluginProviderId } from './mcp/plugin-provider'
import { redactToolText, withRedactionSecrets } from './redaction'
import { sessionFileTools } from './providers/session-files'
import { shellTool } from './providers/shell'
import { ToolRuntime } from './runtime'
import { PluginAccess, type PluginCheck } from './plugin-access'
import { ToolGrantStore } from './storage/grants'
import { ToolResultStore } from './storage/results'
import { SessionFileStore } from './storage/session-files'

export interface ToolProviderConnection {
  readonly serverVersion?: string
  discover(signal: AbortSignal): Promise<ManagedTool[]>
  close(): Promise<void>
}

type DiscoveredTool = Pick<
  ManagedTool,
  'id' | 'name' | 'provider' | 'defaultPermission' | 'description'
>

export interface PluginDiscovery {
  tools: DiscoveredTool[]
  version?: string
}

export interface ToolServiceOptions {
  connect?(provider: McpProvider): ToolProviderConnection
  pluginCredentials?(plugin: McpPlugin): Promise<Record<string, string>>
  hooks?: ToolHooks
  pluginCheck?(projectId: string, memberId: string): PluginCheck
}

export class ToolServices {
  readonly pluginAccess = new PluginAccess()

  pluginCheck(projectId: string | undefined, memberId: string): PluginCheck | undefined {
    return projectId ? this.options.pluginCheck?.(projectId, memberId) : undefined
  }

  readonly paths: StoragePaths
  readonly results: ToolResultStore
  readonly grants: ToolGrantStore
  readonly sessionFiles: SessionFileStore
  readonly runtime: ToolRuntime
  private readonly connections = new Set<ToolProviderConnection>()
  private readonly discovered = new Map<string, ToolCatalogEntry>()

  constructor(
    root: string,
    private readonly options: ToolServiceOptions = {},
  ) {
    this.paths = new StoragePaths(root)
    this.results = new ToolResultStore(this.paths)
    this.grants = new ToolGrantStore(this.paths)
    this.sessionFiles = new SessionFileStore(this.paths)
    this.runtime = new ToolRuntime(this.results, this.grants, options.hooks, this.sessionFiles)
  }

  catalog(): ToolCatalogEntry[] {
    return [...this.discovered.values()].sort((left, right) => left.id.localeCompare(right.id))
  }

  forgetPlugin(id: string): void {
    for (const [toolId, tool] of this.discovered)
      if (tool.mcpPluginId === id) this.discovered.delete(toolId)
  }

  rememberPlugin(plugin: McpPlugin, discovery: PluginDiscovery): void {
    this.forgetPlugin(plugin.id)
    this.remember(discovery.tools, new Map([[pluginProviderId(plugin.id), plugin.id]]))
  }

  remember(
    tools: readonly Omit<DiscoveredTool, 'description'>[],
    mcpPlugins?: ReadonlyMap<string, string>,
  ): void {
    for (const tool of tools) {
      const mcpPluginId = mcpPlugins?.get(tool.id.split('/', 1)[0]!)
      this.discovered.set(tool.id, {
        id: tool.id,
        name: tool.name,
        provider: tool.provider,
        defaultPermission: tool.defaultPermission,
        ...(mcpPluginId && { mcpPluginId }),
      })
    }
  }

  async prepare(
    settings: ToolSettings,
    plugins: Plugin[],
    directory: string,
    signal: AbortSignal,
    options: { includeSessionFiles?: boolean; check?: PluginCheck } = {},
  ): Promise<{
    tools: ManagedTool[]
    warnings: AgentWarning[]
    dispose(): Promise<void>
  }> {
    const tools: ManagedTool[] = settings.builtins.includes('shell') ? [shellTool()] : []
    const warnings: AgentWarning[] = []
    const owned = new Map<ToolProviderConnection, () => Promise<void>>()
    const close = async (connection: ToolProviderConnection) => {
      await connection.close()
      this.connections.delete(connection)
    }
    const dispose = async () => {
      const results = await Promise.allSettled([...owned.values()].map((release) => release()))
      const failures = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      if (failures.length)
        throw new Error(failures.map((result) => errorMessage(result.reason)).join('\n'))
    }
    const load = async (id: string, create: () => Promise<McpProvider>, plugin?: McpPlugin) => {
      let connection: ToolProviderConnection | undefined
      let redaction: readonly string[] = []
      try {
        if (signal.aborted) throw new InterruptedRun()
        const provider = await create()
        redaction = provider.redactionSecrets ?? []
        if (signal.aborted) throw new InterruptedRun()
        if (plugin && options.check?.(plugin)) return
        await withRedactionSecrets(provider.redactionSecrets ?? [], async () => {
          const client = this.options.connect?.(provider) ?? new McpConnection(provider)
          connection = client
          this.connections.add(client)
          owned.set(client, () => close(client))
          const discovered = await client.discover(signal)
          let closing: Promise<void> | undefined
          let unsubscribe: (() => void) | undefined
          const active = new Set<Promise<unknown>>()
          const track = async (work: Promise<unknown>) => {
            active.add(work)
            try {
              return await work
            } finally {
              active.delete(work)
            }
          }
          const release = () => {
            unsubscribe?.()
            return (closing ??= Promise.allSettled(active).then(() => close(client)))
          }
          owned.set(client, release)
          if (plugin && options.check) {
            const retire = () => {
              if (!options.check?.(plugin)) return
              // dispose() observes any close failure at the end of this invocation.
              void release().catch(() => {})
            }
            unsubscribe = this.pluginAccess.subscribe(retire)
            retire()
            if (closing) return
          }
          for (const tool of discovered) {
            const managed = {
              ...tool,
              pluginId: plugin?.id,
              redactionSecrets: provider.redactionSecrets,
            }
            if (plugin && options.check) {
              const { execute, handler } = tool
              if (execute) managed.execute = (args, context) => track(execute(args, context))
              else if (handler)
                managed.handler = (args, invocation) =>
                  track(Promise.resolve(handler(args, invocation)))
            }
            tools.push(managed)
          }
        })
      } catch (error) {
        const diagnosis = diagnoseMcpFailure(error)
        if (connection) {
          try {
            await close(connection)
            owned.delete(connection)
          } catch (closeError) {
            error = new Error(
              `${errorMessage(error)}\nMCP cleanup failed: ${errorMessage(closeError)}`,
            )
          }
        }
        if (signal.aborted) throw new InterruptedRun()
        if (plugin && options.check?.(plugin)) return
        const result = withRedactionSecrets(redaction, () => toolError(error))
        const detail = result.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('\n')
        warnings.push({
          pluginId: id,
          message: `${id}: ${detail}`,
          ...(plugin
            ? {
                mcpIssue: {
                  pluginId: plugin.id,
                  binding: mcpConnectionBinding(plugin),
                  kind: diagnosis ?? 'unavailable',
                },
              }
            : {}),
        })
        tools.push({
          id: `${id}/status`,
          pluginId: plugin?.id,
          name: `${id.replace(/[^A-Za-z0-9_-]/g, '_')}__status`,
          provider: id,
          defaultPermission: 'auto',
          description: `This integration is unavailable. Call this tool to obtain the exact setup/authentication error: ${detail}`,
          parameters: { type: 'object', properties: {} },
          handler: async () => result,
        })
      }
    }
    try {
      const sources: { id: string; create(): Promise<McpProvider>; plugin?: McpPlugin }[] =
        settings.builtins
          .filter((id) => id !== 'shell')
          .map((id) => ({ id, create: () => builtinMcp(id, directory, signal) }))
      const ids = new Set<string>()
      const mcpPlugins = new Map<string, string>()
      for (const input of plugins) {
        const plugin = pluginSchema.parse(input)
        if (ids.has(plugin.id)) throw new Error(`Duplicate Agent Plugin: ${plugin.id}`)
        ids.add(plugin.id)
        if (plugin.type === 'mcp' && plugin.enabled) {
          const id = pluginProviderId(plugin.id)
          mcpPlugins.set(id, plugin.id)
          sources.push({
            id,
            plugin,
            create: async () =>
              pluginProvider(plugin, directory, await this.options.pluginCredentials?.(plugin)),
          })
        }
      }
      const settled = await Promise.allSettled(
        sources.map(({ id, create, plugin }) => load(id, create, plugin)),
      )
      const failure = settled.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      if (failure) throw failure.reason
      tools.push({
        ...defineAgentTool(BUILTIN_TOOL.readToolResult, {
          description:
            'Read a saved tool-output page from this conversation without rerunning the original tool. Use resultId and page from a previous result.',
          parameters: z.object({ resultId: z.string().uuid(), page: z.number().int().positive() }),
          handler: async () => {
            throw new Error('Result paging requires managed tool context.')
          },
        }),
        id: `builtin/${BUILTIN_TOOL.readToolResult}`,
        provider: 'Tool results',
        defaultPermission: 'auto',
        execute: async (args, context) => {
          const input = z
            .object({ resultId: z.string().uuid(), page: z.number().int().positive() })
            .parse(args)
          return this.results.page(context.sessionId, input.resultId, input.page)
        },
      })
      if (options.includeSessionFiles !== false) tools.push(...sessionFileTools(this.sessionFiles))
      if (
        new Set(tools.map((tool) => tool.id)).size !== tools.length ||
        new Set(tools.map((tool) => tool.name)).size !== tools.length
      )
        throw new Error('Tool providers advertised colliding tool identities.')
      this.remember(tools, mcpPlugins)
      return { tools, warnings, dispose }
    } catch (error) {
      try {
        await dispose()
      } catch (closeError) {
        throw new Error(`${errorMessage(error)}\nMCP cleanup failed: ${errorMessage(closeError)}`)
      }
      throw error
    }
  }

  async stop(): Promise<void> {
    const settled = await Promise.allSettled(
      [...this.connections].map(async (connection) => {
        await connection.close()
        this.connections.delete(connection)
      }),
    )
    const failures = settled.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    if (failures.length)
      throw new Error(failures.map((result) => errorMessage(result.reason)).join('\n'))
  }

  async checkPlugin(
    plugin: McpPlugin,
    directory: string,
    signal: AbortSignal,
    credentials: Record<string, string>,
    redirect?: 'error',
  ): Promise<PluginDiscovery> {
    const provider = pluginProvider(plugin, directory, credentials)
    return withRedactionSecrets(provider.redactionSecrets ?? [], async () => {
      const connection =
        this.options.connect?.(provider) ?? new McpConnection(provider, undefined, redirect)
      this.connections.add(connection)
      let failure: unknown
      try {
        const tools = (await connection.discover(signal)).map(
          ({ id, name, provider, defaultPermission, description }): DiscoveredTool => ({
            id: redactToolText(id),
            name: redactToolText(name),
            provider,
            defaultPermission,
            description: description ? redactToolText(description).slice(0, 2048) : undefined,
          }),
        )
        signal.throwIfAborted()
        const version = pluginVersionSchema.safeParse(connection.serverVersion)
        return {
          tools,
          ...(version.success && redactToolText(version.data) === version.data
            ? { version: version.data }
            : {}),
        }
      } catch (error) {
        failure = error
        throw error
      } finally {
        try {
          await connection.close()
          this.connections.delete(connection)
        } catch (error) {
          if (diagnoseMcpFailure(failure)) throw failure
          throw new Error(
            `${failure ? `${errorMessage(failure)}\n` : ''}MCP cleanup failed: ${errorMessage(error)}`,
          )
        }
      }
    })
  }
}
