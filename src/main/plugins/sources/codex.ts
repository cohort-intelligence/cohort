import { join } from 'node:path'
import {
  ToolSourceAdapter,
  sourceObject,
  type NativeMcpServer,
  type NormalizedMcpServer,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceLocation,
} from './base'
import { location, sharedUserSkills } from './shared'

export class CodexToolSource extends ToolSourceAdapter {
  readonly id = 'codex'
  readonly label = 'Codex'
  readonly mcpFormat = 'toml'
  protected locations(context: ToolSourceContext): ToolSourceLocation[] {
    const directory = context.environment.CODEX_HOME || join(context.home, '.codex')
    const user = { directory, label: 'User configuration' }
    return [
      sharedUserSkills(context.home),
      location(join(directory, 'skills'), user, 'skill', 'user', 'Codex user Skills'),
      location(join(directory, 'config.toml'), user, 'mcp', 'user', 'Codex MCP', 'toml'),
      ...this.projectDirectories(context).flatMap(({ path, root }) => [
        location(join(path, '.agents', 'skills'), root, 'skill', 'project', 'Repository Skills'),
        location(
          join(path, '.codex', 'config.toml'),
          root,
          'mcp',
          'project',
          'Repository Codex MCP',
          'toml',
        ),
      ]),
    ]
  }
  protected servers(configuration: Record<string, unknown>): NativeMcpServer[] {
    return Object.entries(
      sourceObject(configuration.mcp_servers ?? {}, 'mcp_servers must be an object.'),
    ).map(([name, configuration]) => ({ name, configuration }))
  }
  protected normalizeServer(value: unknown, source: RegisteredToolSource): NormalizedMcpServer {
    const normalized = super.normalizeServer(value, source)
    const configuration = normalized.configuration
    const warnings = normalized.warnings
    for (const field of ['env', 'http_headers']) {
      const values = configuration[field]
      if (
        values &&
        Object.values(sourceObject(values)).some(
          (value) => typeof value === 'string' && value.includes('${'),
        )
      )
        throw new Error(
          'Codex literal values containing expressions need manual review. Use env_vars or env_http_headers for variable bindings.',
        )
    }
    if ('enabled_tools' in configuration)
      throw new Error(
        'Per-server tool allowlists cannot be imported without changing their meaning, including an empty allowlist.',
      )
    if ('disabled_tools' in configuration) {
      if (!Array.isArray(configuration.disabled_tools) || configuration.disabled_tools.length)
        throw new Error(
          'Per-server tool restrictions cannot be imported without changing their meaning.',
        )
      delete configuration.disabled_tools
    }
    for (const field of ['startup_timeout_sec', 'startup_timeout_ms', 'tool_timeout_sec']) {
      if (field in configuration) {
        warnings.push('Source-specific connection and tool timeouts use Cohort defaults.')
        delete configuration[field]
      }
    }
    if ('enabled' in configuration) {
      if (typeof configuration.enabled !== 'boolean') throw new Error('enabled must be a boolean.')
      configuration.disabled = !configuration.enabled
      delete configuration.enabled
    }
    if ('env_vars' in configuration) {
      configuration.environment = configuration.env_vars
      delete configuration.env_vars
    }
    if ('http_headers' in configuration) {
      configuration.headers = configuration.http_headers
      delete configuration.http_headers
    }
    if ('env_http_headers' in configuration) {
      configuration.headerEnvironment = configuration.env_http_headers
      delete configuration.env_http_headers
    }
    if ('bearer_token_env_var' in configuration) {
      const variable = configuration.bearer_token_env_var
      if (typeof variable !== 'string')
        throw new Error('bearer_token_env_var must name an environment variable.')
      const headers = sourceObject(configuration.headerEnvironment ?? {})
      if (Object.keys(headers).some((name) => name.toLowerCase() === 'authorization'))
        throw new Error('Multiple Authorization header sources cannot be imported safely.')
      configuration.headerEnvironment = { ...headers, Authorization: variable }
      configuration.headerPrefixes = { Authorization: 'Bearer ' }
      delete configuration.bearer_token_env_var
    }
    return { configuration, warnings }
  }
}
