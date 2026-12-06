import { join } from 'node:path'
import {
  ToolSourceAdapter,
  type NormalizedMcpServer,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceLocation,
} from './base'
import { location, sharedUserSkills } from './shared'

export class CopilotCliToolSource extends ToolSourceAdapter {
  readonly id = 'copilot-cli'
  readonly label = 'GitHub Copilot CLI'
  protected locations(context: ToolSourceContext): ToolSourceLocation[] {
    const directory = context.environment.COPILOT_HOME || join(context.home, '.copilot')
    const user = { directory, label: 'User configuration' }
    return [
      location(join(directory, 'skills'), user, 'skill', 'user', 'Copilot user Skills'),
      sharedUserSkills(context.home),
      {
        ...location(
          join(directory, 'installed-plugins'),
          user,
          'skill',
          'user',
          'Installed Copilot Plugin Skills',
        ),
        defaultSelected: false,
      },
      location(join(directory, 'mcp-config.json'), user, 'mcp', 'user', 'Copilot CLI MCP'),
      ...this.projectDirectories(context).flatMap(({ path, root }) => [
        location(
          join(path, '.github', 'skills'),
          root,
          'skill',
          'project',
          'Repository Copilot Skills',
        ),
        location(
          join(path, '.agents', 'skills'),
          root,
          'skill',
          'project',
          'Shared repository Skills',
        ),
        location(
          join(path, '.claude', 'skills'),
          root,
          'skill',
          'project',
          'Claude-compatible repository Skills',
        ),
        location(join(path, '.mcp.json'), root, 'mcp', 'project', 'Shared repository MCP'),
        location(
          join(path, '.github', 'mcp.json'),
          root,
          'mcp',
          'project',
          'Repository Copilot CLI MCP',
        ),
      ]),
    ]
  }
  protected normalizeServer(value: unknown, source: RegisteredToolSource): NormalizedMcpServer {
    const normalized = super.normalizeServer(value, source)
    const configuration = normalized.configuration
    if (configuration.type === 'local') configuration.type = 'stdio'
    if ('tools' in configuration) {
      if (
        !Array.isArray(configuration.tools) ||
        configuration.tools.length !== 1 ||
        configuration.tools[0] !== '*'
      )
        throw new Error(
          'Restricted Copilot tool lists cannot be imported without changing their meaning.',
        )
      delete configuration.tools
    }
    return normalized
  }
}
