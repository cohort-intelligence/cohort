import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pluginEnvironmentNames, type McpPlugin } from '../../shared/plugin-library'

export class PluginCredentialError extends Error {}

export function mcpConnectionBinding(plugin: McpPlugin): string {
  const sorted = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)))
  return createHash('sha256')
    .update(
      JSON.stringify({
        transport: plugin.transport,
        command: plugin.command,
        args: plugin.args,
        cwd: plugin.cwd,
        url: plugin.url,
        environment: [...plugin.environment].sort(),
        environmentAliases: plugin.environmentAliases
          ? sorted(plugin.environmentAliases)
          : undefined,
        headerPrefixes: plugin.headerPrefixes ? sorted(plugin.headerPrefixes) : undefined,
        headerEnvironment: sorted(plugin.headerEnvironment ?? {}),
      }),
    )
    .digest('hex')
}

export function pluginWorkingDirectory(plugin: McpPlugin, directory: string): string {
  return plugin.cwd ? resolve(directory, plugin.cwd) : directory
}

export function resolvePluginEnvironment(
  plugin: McpPlugin,
  credentials: Record<string, string> = {},
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return Object.fromEntries(
    pluginEnvironmentNames(plugin).map((name) => {
      const aliases = plugin.environmentAliases ?? {}
      const source = Object.hasOwn(aliases, name) ? aliases[name]! : name
      const value =
        (Object.hasOwn(credentials, name) ? credentials[name] : undefined) ??
        (Object.hasOwn(environment, source) ? environment[source] : undefined)
      if (typeof value !== 'string' || !value.length)
        throw new PluginCredentialError(
          `Plugin "${plugin.name}" requires environment variable ${source}.`,
        )
      return [name, value]
    }),
  )
}
