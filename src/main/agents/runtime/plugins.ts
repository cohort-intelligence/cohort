import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pluginSchema } from '../../../shared/contracts'
import { MCP_TRANSPORT, PLUGIN_TYPE } from '../../../shared/team-values'
import type { AgentWarning } from './interfaces/events'
import type { AgentRequest } from './interfaces/runtime'
import { pluginWorkingDirectory, resolvePluginEnvironment } from '../../plugins/plugin-connection'

export type McpBinding =
  | {
      type: 'stdio'
      command: string
      args: string[]
      env: Record<string, string>
      workingDirectory: string
    }
  | { type: 'http'; url: string }

export interface ResolvedPlugins {
  skillDirectories: string[]
  skillState: string[]
  mcpServers: Record<string, McpBinding>
  blocked: AgentWarning[]
}

export async function resolveAgentPlugins(request: AgentRequest): Promise<ResolvedPlugins> {
  const result: ResolvedPlugins = {
    skillDirectories: [],
    skillState: [],
    mcpServers: {},
    blocked: [],
  }
  const ids = new Set<string>()
  for (const input of request.plugins) {
    const plugin = pluginSchema.parse(input)
    if (ids.has(plugin.id)) throw new Error(`Duplicate Agent Plugin: ${plugin.id}`)
    ids.add(plugin.id)
    if (!plugin.enabled) continue
    if (plugin.type === PLUGIN_TYPE.skill) {
      const directory = resolve(request.directory, plugin.directory)
      if (!(await stat(join(directory, 'SKILL.md'))).isFile())
        throw new Error(`Plugin "${plugin.name}" does not contain SKILL.md.`)
      result.skillDirectories.push(directory)
      result.skillState.push(
        createHash('sha256')
          .update(await readFile(join(directory, 'SKILL.md')))
          .digest('hex'),
      )
    } else if (request.access.readOnly) {
      result.blocked.push({
        pluginId: plugin.id,
        message: `Plugin "${plugin.name}" is disabled by the read-only policy. MCP tools are unavailable for inspection-only work.`,
      })
    } else if (plugin.transport === MCP_TRANSPORT.stdio) {
      const environment = resolvePluginEnvironment(plugin)
      result.mcpServers[plugin.id] = {
        type: MCP_TRANSPORT.stdio,
        command: plugin.command,
        args: plugin.args,
        env: environment,
        workingDirectory: pluginWorkingDirectory(plugin, request.directory),
      }
    } else {
      result.mcpServers[plugin.id] = { type: MCP_TRANSPORT.http, url: plugin.url }
    }
  }
  return result
}
