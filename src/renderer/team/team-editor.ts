import {
  errorMessage,
  type Plugin,
  type TeamDefinition,
  type TeamMember,
} from '../../shared/contracts'
import { MCP_TRANSPORT, MEMBER_ROLE, PLUGIN_TYPE, TEAM_LIMITS } from '../../shared/team-values'
import {
  effectiveAgentTools,
  effectiveModel,
  effectivePluginIds,
  effectiveProvider,
} from '../../shared/agent-settings'
import { defaultToolSettings } from '../../shared/tool-settings'

export const roleLabels = {
  [MEMBER_ROLE.coordinator]: 'Coordinator',
  [MEMBER_ROLE.specialist]: 'Specialist',
  [MEMBER_ROLE.implementer]: 'Implementer',
  [MEMBER_ROLE.reviewer]: 'Reviewer',
}

export function newTeamMember(): TeamMember {
  return {
    id: crypto.randomUUID(),
    name: 'New member',
    role: MEMBER_ROLE.specialist,
    prompt: '',
    model: null,
    reasoningEffort: null,
    plugins: [],
  }
}

export function newAgentDraft(team: TeamDefinition): TeamMember {
  const coordinator = team.members.find((member) => member.role === MEMBER_ROLE.coordinator)
  if (!coordinator) throw new Error('The Team needs a Coordinator before creating another Agent.')
  return {
    ...newTeamMember(),
    name: '',
    settingsMode: 'explicit',
    provider: structuredClone(effectiveProvider(team, coordinator)),
    model: effectiveModel(team, coordinator),
    reasoningEffort: coordinator.reasoningEffort ?? null,
    tools: { builtins: [...(team.tools ?? defaultToolSettings()).builtins], disabled: [] },
  }
}

export function duplicateAgentDraft(team: TeamDefinition, source: TeamMember): TeamMember {
  const suffix = ' copy'
  const base = source.name
    .trim()
    .slice(0, TEAM_LIMITS.memberName - suffix.length)
    .trimEnd()
  const effectiveTools = effectiveAgentTools(team, source)
  return {
    ...newTeamMember(),
    name: base ? `${base}${suffix}` : '',
    role: source.role === MEMBER_ROLE.coordinator ? MEMBER_ROLE.specialist : source.role,
    prompt: source.prompt,
    settingsMode: 'explicit',
    provider: structuredClone(effectiveProvider(team, source)),
    model: effectiveModel(team, source),
    reasoningEffort: source.reasoningEffort ?? null,
    plugins: [...effectivePluginIds(team, source)],
    tools: {
      builtins: [...effectiveTools.settings.builtins],
      disabled: [...effectiveTools.disabled],
    },
  }
}

export function newPlugin(type: Plugin['type']): Plugin {
  const base = {
    id: crypto.randomUUID(),
    name: type === PLUGIN_TYPE.skill ? 'New skill' : 'New MCP',
    enabled: false,
  }
  return type === PLUGIN_TYPE.skill
    ? { ...base, type, directory: '' }
    : {
        ...base,
        type,
        transport: MCP_TRANSPORT.stdio,
        command: '',
        args: [],
        url: '',
        environment: [],
      }
}

export function removePlugin(team: TeamDefinition, pluginId: string): TeamDefinition {
  return {
    ...team,
    plugins: team.plugins.filter((item) => item.id !== pluginId),
    defaults: {
      ...team.defaults,
      plugins: team.defaults.plugins.filter((id) => id !== pluginId),
    },
    members: team.members.map((member) => ({
      ...member,
      plugins: member.plugins.filter((id) => id !== pluginId),
      ...(member.excludedPlugins
        ? { excludedPlugins: member.excludedPlugins.filter((id) => id !== pluginId) }
        : {}),
    })),
  }
}

export function normalizePluginFields(team: TeamDefinition): TeamDefinition {
  return {
    ...team,
    plugins: team.plugins.map((plugin) =>
      plugin.type === PLUGIN_TYPE.skill
        ? plugin
        : {
            ...plugin,
            args: plugin.args.filter((argument) => argument !== ''),
            environment: plugin.environment.map((name) => name.trim()).filter(Boolean),
          },
    ),
  }
}

export function teamDefinitionInput(
  normalized: TeamDefinition,
  advanced: boolean,
  configuration: string,
): { definition: unknown; error: null } | { definition?: never; error: string } {
  if (!advanced) return { definition: normalized, error: null }
  try {
    const definition: unknown = JSON.parse(configuration)
    return { definition, error: null }
  } catch (failure) {
    return { error: `Invalid JSON: ${errorMessage(failure)}` }
  }
}
