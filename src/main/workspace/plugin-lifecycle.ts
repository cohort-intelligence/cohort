import { effectivePluginIds } from '../../shared/agent-settings'
import type { Project, TeamDefinition } from '../../shared/contracts'
import type { GlobalSettings } from '../../shared/settings'
import { mcpConnectionBinding } from '../plugins/plugin-connection'
import type { PluginCheck } from '../tools/plugin-access'
import { pluginProviderId } from '../tools/mcp/plugin-provider'

export function workspacePluginCheck(
  settings: () => GlobalSettings,
  project: () => Project | undefined,
  memberId: string,
): PluginCheck {
  return (plugin, toolId) => {
    const global = settings()
    if (global.removedPlugins?.some(({ id }) => id === plugin.id)) return 'removed'
    const library = global.plugins.find((entry) => entry.plugin.id === plugin.id)?.plugin
    const team = project()?.team
    const current = team?.plugins.find((entry) => entry.id === plugin.id)
    if (!current || !team) return library ? 'unassigned' : 'removed'
    if (!current.enabled || library?.enabled === false) return 'disabled'
    const member = team.members.find((entry) => entry.id === memberId)
    if (!member || !effectivePluginIds(team, member).has(plugin.id)) return 'unassigned'
    if (toolId && member.tools?.disabled?.includes(toolId)) return 'unassigned'
    if (toolId && team.tools?.permissions[toolId] === 'deny') return 'changed'
    if (
      plugin.type === 'skill'
        ? current.type !== 'skill' || current.directory !== plugin.directory
        : current.type !== 'mcp' || mcpConnectionBinding(current) !== mcpConnectionBinding(plugin)
    )
      return 'changed'
  }
}

export function withoutRemovedPlugins(
  team: TeamDefinition,
  settings: GlobalSettings,
): TeamDefinition {
  if (!settings.removedPlugins?.length) return team
  const removed = new Set(settings.removedPlugins.map(({ id }) => id))
  const obsolete = team.plugins.filter(({ id }) => removed.has(id))
  if (!obsolete.length) return team
  const providers = new Set(obsolete.map(({ id }) => pluginProviderId(id)))
  const keepTool = (id: string) => !providers.has(id.split('/', 1)[0]!)
  const keep = (id: string) => !removed.has(id)
  const next = structuredClone(team)
  next.plugins = next.plugins.filter(({ id }) => keep(id))
  next.defaults.plugins = next.defaults.plugins.filter(keep)
  for (const member of next.members) {
    member.plugins = member.plugins.filter(keep)
    if (member.excludedPlugins) member.excludedPlugins = member.excludedPlugins.filter(keep)
    if (member.tools?.disabled) member.tools.disabled = member.tools.disabled.filter(keepTool)
  }
  if (next.tools)
    for (const id of Object.keys(next.tools.permissions))
      if (!keepTool(id)) delete next.tools.permissions[id]
  return next
}
