import { join } from 'node:path'
import {
  ToolSourceAdapter,
  sourceObject,
  sourcePathKey,
  type NativeMcpServer,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceLocation,
} from './base'
import { location } from './shared'

export class ClaudeToolSource extends ToolSourceAdapter {
  readonly id = 'claude'
  readonly label = 'Claude Code'
  protected locations(context: ToolSourceContext): ToolSourceLocation[] {
    const config = context.environment.CLAUDE_CONFIG_DIR
    const directory = config || join(context.home, '.claude')
    const user = { directory, label: 'User configuration' }
    const settingsRoot = config ? user : { directory: context.home, label: 'User home' }
    const settings = join(settingsRoot.directory, '.claude.json')
    return [
      location(join(directory, 'skills'), user, 'skill', 'user', 'Claude user Skills'),
      {
        ...location(
          join(directory, 'plugins', 'cache'),
          user,
          'skill',
          'user',
          'Cached Claude Plugin Skills',
        ),
        defaultSelected: false,
      },
      location(settings, settingsRoot, 'mcp', 'user', 'Claude user MCP'),
      ...(context.project
        ? [
            location(
              settings,
              settingsRoot,
              'mcp',
              'project',
              'Claude local repository MCP',
              'json',
              `project:${sourcePathKey(context.project.directory, context.platform)}`,
            ),
          ]
        : []),
      ...this.projectDirectories(context).flatMap(({ path, root }) => [
        location(
          join(path, '.claude', 'skills'),
          root,
          'skill',
          'project',
          'Repository Claude Skills',
        ),
        location(join(path, '.mcp.json'), root, 'mcp', 'project', 'Shared repository MCP'),
      ]),
    ]
  }
  protected async servers(
    configuration: Record<string, unknown>,
    source: RegisteredToolSource,
  ): Promise<NativeMcpServer[]> {
    if (!source.definition.section?.startsWith('project:'))
      return super.servers(configuration, source)
    const projects = sourceObject(
      configuration.projects ?? {},
      'Claude projects must be an object.',
    )
    const directory = source.context.project!.directory
    const matches = Object.entries(projects).filter(
      ([path]) =>
        sourcePathKey(path, source.context.platform) ===
        sourcePathKey(directory, source.context.platform),
    )
    if (matches.length > 1)
      throw new Error('Multiple Claude project records match this repository.')
    return super.servers(sourceObject(matches[0]?.[1] ?? {}), source)
  }
}
