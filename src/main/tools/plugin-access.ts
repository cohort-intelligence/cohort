import type { Plugin } from '../../shared/contracts'
import type { ManagedTool, ToolResult } from './interfaces'
import { redactToolText, withRedactionSecrets } from './redaction'

export type PluginBlock = 'removed' | 'disabled' | 'unassigned' | 'changed'
export type PluginCheck = (plugin: Plugin, toolId?: string) => PluginBlock | undefined

function label(value: string): string {
  return JSON.stringify(
    redactToolText(value)
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .slice(0, 128),
  )
}

function pluginDenial(plugin: Plugin, toolId: string, block: PluginBlock): ToolResult {
  const skill = plugin.type === 'skill'
  const resource = skill ? `Skill ${label(plugin.name)}` : `MCP server ${label(plugin.name)}`
  const target = skill
    ? resource
    : `Tool ${label(toolId.slice(toolId.indexOf('/') + 1))} from ${resource}`
  const cause =
    block === 'unassigned'
      ? 'is no longer assigned to this Agent'
      : block === 'changed'
        ? 'has a stale authorization'
        : `is unavailable because the ${skill ? 'Skill' : 'MCP server'} was ${block}`
  const denial = {
    status: 'denied' as const,
    code: `${skill ? 'SKILL' : 'TOOL'}_${block.toUpperCase()}`,
    reason: `${target} ${cause}. Do not retry this call.`,
    executed: false,
    retryable: false,
  }
  return {
    type: 'tool_result',
    status: denial.status,
    structuredContent: denial,
    content: [{ type: 'text', text: JSON.stringify(denial) }],
  }
}

export class PluginAccess {
  private readonly watchers = new Set<() => void>()
  private readonly readers = new Map<string, Set<Promise<unknown>>>()

  changed(): void {
    for (const check of this.watchers) check()
  }

  subscribe(refresh: () => void): () => void {
    this.watchers.add(refresh)
    return () => this.watchers.delete(refresh)
  }

  watch(tool: ManagedTool, plugins: Plugin[], check: PluginCheck, releases: (() => void)[]): void {
    const blocked = new Set<string>()
    const refresh = () => {
      for (const plugin of plugins) {
        const block = check(plugin, tool.id)
        if (block) blocked.add(plugin.id)
      }
    }
    refresh()
    releases.push(this.subscribe(refresh))
    tool.denial = (args) => {
      const id = args && typeof args === 'object' && 'skillId' in args ? args.skillId : undefined
      const plugin = plugins.find((item) => item.type === 'mcp' || item.id === id)
      if (!plugin) return undefined
      const block = check(plugin, tool.id) ?? (blocked.has(plugin.id) ? 'changed' : undefined)
      return (
        block &&
        withRedactionSecrets(tool.redactionSecrets ?? [], () =>
          pluginDenial(plugin, tool.id, block),
        )
      )
    }
  }

  async read<T>(id: string, action: () => Promise<T>): Promise<T> {
    const active = this.readers.get(id) ?? new Set<Promise<unknown>>()
    this.readers.set(id, active)
    const work = action()
    active.add(work)
    try {
      return await work
    } finally {
      active.delete(work)
      if (!active.size) this.readers.delete(id)
    }
  }

  idle(id: string): Promise<unknown> | undefined {
    const active = this.readers.get(id)
    return active && Promise.allSettled(active)
  }
}
