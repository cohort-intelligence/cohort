import { ToolSourceAdapter, isSourceObject, sourceObject, type ToolSourceLocation } from './base'

export class ManualToolSource extends ToolSourceAdapter {
  readonly id = 'manual'
  readonly label = 'Manual sources'

  constructor(private readonly adapters: readonly ToolSourceAdapter[]) {
    super()
  }

  protected locations(): ToolSourceLocation[] {
    return []
  }

  protected override decodeConfiguration(text: string): {
    adapter: ToolSourceAdapter
    data: Record<string, unknown>
  } {
    const format = /^\s*(?:\{|\/[/*])/.test(text) ? 'jsonc' : 'toml'
    const data = this.parseConfiguration(text, format)
    const sections = (format === 'toml' ? ['mcp_servers'] : ['mcpServers', 'servers']).filter(
      (key) => Object.hasOwn(data, key),
    )
    const [section] = sections
    if (!section)
      throw new Error(
        'No MCP section found. Choose a configuration containing mcpServers, servers, or mcp_servers.',
      )
    if (sections.length > 1)
      throw new Error(
        'This file contains multiple MCP formats. Choose a file with one MCP section.',
      )
    const servers = sourceObject(data[section], `${section} must be an object.`)

    let toolId: string | undefined
    if (section === 'mcp_servers') toolId = 'codex'
    else if (section === 'servers') toolId = 'copilot-vscode'
    else if (
      Object.values(servers).some(
        (server) =>
          isSourceObject(server) && (server.type === 'local' || Object.hasOwn(server, 'tools')),
      )
    )
      toolId = 'copilot-cli'

    // The shared mcpServers shape does not identify a particular tool.
    if (!toolId) return { adapter: this, data }
    const adapter = this.adapters.find((item) => item.id === toolId)
    if (!adapter)
      throw new Error('This MCP format is not supported by the available import sources.')
    return { adapter, data }
  }
}
