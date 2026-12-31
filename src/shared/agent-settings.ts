import type { TeamDefinition, TeamMember } from './contracts'
import { COPILOT_PROVIDER, sameProvider } from './model-provider'
import { defaultToolSettings } from './tool-settings'

export function effectiveProvider(team: TeamDefinition, member: TeamMember) {
  return member.provider ?? team.defaults.provider ?? COPILOT_PROVIDER
}

export function effectiveModel(team: TeamDefinition, member: TeamMember): string | null {
  if (member.settingsMode === 'explicit') return member.model
  const inheritsProvider =
    !member.provider || sameProvider(member.provider, team.defaults.provider ?? COPILOT_PROVIDER)
  return member.model ?? (inheritsProvider ? team.defaults.model : null)
}

export function agentRuntimeSettings(
  member: TeamMember,
): Pick<TeamMember, 'provider' | 'model' | 'reasoningEffort' | 'contextTier'> {
  return {
    contextTier: member.contextTier,
    provider: member.provider,
    model: member.model,
    reasoningEffort: member.reasoningEffort,
  }
}

export function effectivePluginIds(team: TeamDefinition, member: TeamMember): Set<string> {
  const excluded = new Set(member.excludedPlugins ?? [])
  const defaults = member.settingsMode === 'explicit' ? [] : team.defaults.plugins
  return new Set([...defaults, ...member.plugins].filter((id) => !excluded.has(id)))
}

export function assignPlugin(
  team: TeamDefinition,
  member: TeamMember,
  id: string,
  enabled: boolean,
): TeamMember {
  return assignPlugins(team, member, [id], enabled)
}

export function assignPlugins(
  team: TeamDefinition,
  member: TeamMember,
  ids: readonly string[],
  enabled: boolean,
): TeamMember {
  if (!ids.length) return member
  const plugins = new Set(member.plugins)
  const excluded = new Set(member.excludedPlugins ?? [])
  const defaults = new Set(team.defaults.plugins)
  for (const id of ids) {
    if (enabled) {
      excluded.delete(id)
      if (member.settingsMode === 'explicit' || !defaults.has(id)) plugins.add(id)
    } else {
      plugins.delete(id)
      if (defaults.has(id)) excluded.add(id)
    }
  }
  return { ...member, plugins: [...plugins], excludedPlugins: [...excluded] }
}

export function effectiveAgentTools(team: TeamDefinition, member: TeamMember) {
  const settings = team.tools ?? defaultToolSettings()
  return {
    settings: {
      ...settings,
      builtins: settings.builtins.filter(
        (id) => !member.tools?.builtins || member.tools.builtins.includes(id),
      ),
    },
    disabled: member.tools?.disabled ?? [],
  }
}
