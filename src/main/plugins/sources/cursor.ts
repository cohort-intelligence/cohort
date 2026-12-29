import { join } from 'node:path'
import {
  ToolSourceAdapter,
  type NormalizedMcpServer,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceLocation,
} from './base'
import { location, sharedUserSkills } from './shared'

export class CursorToolSource extends ToolSourceAdapter {
  readonly id = 'cursor'
  readonly label = 'Cursor'
  readonly mcpFormat = 'jsonc'
  protected readonly workspaceVariables = true

  protected locations(context: ToolSourceContext): ToolSourceLocation[] {
    const directory = join(context.home, '.cursor')
    const user = { directory, label: 'User configuration' }
    return [
      location(join(directory, 'skills'), user, 'skill', 'user', 'Cursor user Skills'),
      sharedUserSkills(context.home),
      location(join(directory, 'mcp.json'), user, 'mcp', 'user', 'Cursor user MCP'),
      ...this.projectDirectories(context).flatMap(({ path, root }) => [
        location(
          join(path, '.cursor', 'skills'),
          root,
          'skill',
          'project',
          'Repository Cursor Skills',
        ),
        location(
          join(path, '.agents', 'skills'),
          root,
          'skill',
          'project',
          'Shared repository Skills',
        ),
        location(
          join(path, '.cursor', 'mcp.json'),
          root,
          'mcp',
          'project',
          'Repository Cursor MCP',
        ),
      ]),
    ]
  }

  protected normalizeServer(value: unknown, source: RegisteredToolSource): NormalizedMcpServer {
    const server = super.normalizeServer(value, source)
    if ('envFile' in server.configuration)
      throw new Error('Cursor envFile is not imported. Use explicit env references instead.')
    if ('auth' in server.configuration)
      throw new Error(
        'Cursor OAuth (auth) cannot be imported. Configure authentication separately.',
      )
    return server
  }
}
