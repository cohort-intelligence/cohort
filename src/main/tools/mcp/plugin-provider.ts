import { createHash } from 'node:crypto'
import { type McpPlugin } from '../../../shared/plugin-library'
import {
  mcpConnectionBinding,
  pluginWorkingDirectory,
  resolvePluginEnvironment,
} from '../../plugins/plugin-connection'
import { toolEnvironment } from './credentials'
import type { McpProvider } from './contracts'

export function pluginProviderId(pluginId: string): string {
  return `plugin_${createHash('sha256').update(pluginId).digest('hex').slice(0, 16)}`
}

export function pluginProvider(
  plugin: McpPlugin,
  directory: string,
  credentials: Record<string, string> = {},
): McpProvider {
  const environment = resolvePluginEnvironment(plugin, credentials)
  return {
    id: pluginProviderId(plugin.id),
    label: plugin.name,
    plugin: { pluginId: plugin.id, binding: mcpConnectionBinding(plugin) },
    redactionSecrets: Object.values(environment),
    connection:
      plugin.transport === 'http'
        ? {
            type: 'http',
            url: plugin.url,
            headers: Object.fromEntries(
              Object.entries(plugin.headerEnvironment ?? {}).map(([header, name]) => [
                header,
                `${plugin.headerPrefixes?.[header] ?? ''}${environment[name]!}`,
              ]),
            ),
          }
        : {
            type: 'stdio',
            command: plugin.command,
            args: plugin.args,
            environment: { ...toolEnvironment(false), ...environment },
            directory: pluginWorkingDirectory(plugin, directory),
          },
    permission: () => 'ask',
  }
}
