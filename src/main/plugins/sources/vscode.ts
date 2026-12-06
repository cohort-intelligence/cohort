import { basename, join } from 'node:path'
import {
  ToolSourceAdapter,
  sourceObject,
  type NativeMcpServer,
  type ToolSourceContext,
  type ToolSourceLocation,
} from './base'
import { location } from './shared'

export class VsCodeToolSource extends ToolSourceAdapter {
  readonly id = 'copilot-vscode'
  readonly label = 'GitHub Copilot / VS Code'
  readonly mcpFormat = 'jsonc'
  protected readonly workspaceVariables = true
  protected async locations(context: ToolSourceContext): Promise<ToolSourceLocation[]> {
    let configDirectory: string
    if (context.platform === 'win32') {
      configDirectory = context.environment.APPDATA || join(context.home, 'AppData', 'Roaming')
    } else if (context.platform === 'darwin') {
      configDirectory = join(context.home, 'Library', 'Application Support')
    } else {
      configDirectory = context.environment.XDG_CONFIG_HOME || join(context.home, '.config')
    }
    const result: ToolSourceLocation[] = []
    for (const [name, label] of [
      ['Code', 'VS Code'],
      ['Code - Insiders', 'VS Code Insiders'],
    ] as const) {
      const directory = join(configDirectory, name, 'User')
      const root = { directory, label }
      result.push(
        location(join(directory, 'mcp.json'), root, 'mcp', 'user', `${label} user MCP`, 'jsonc'),
      )
      for (const profile of await this.subdirectories(
        join(directory, 'profiles'),
        `${label} profiles`,
      ))
        result.push(
          location(
            join(profile, 'mcp.json'),
            root,
            'mcp',
            'user',
            `${label} profile ${basename(profile)}`,
            'jsonc',
          ),
        )
    }
    for (const { path, root } of this.projectDirectories(context))
      result.push(
        location(
          join(path, '.vscode', 'mcp.json'),
          root,
          'mcp',
          'project',
          'VS Code repository MCP',
          'jsonc',
        ),
      )
    return result
  }
  protected servers(configuration: Record<string, unknown>): NativeMcpServer[] {
    return Object.entries(
      sourceObject(configuration.servers ?? {}, 'VS Code servers must be an object.'),
    ).map(([name, configuration]) => ({ name, configuration }))
  }
}
