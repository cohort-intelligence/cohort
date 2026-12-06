import {
  pluginSchema,
  type Plugin,
  type TeamDefinition,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { assignPlugins } from '../../shared/agent-settings'
import { workspaceContexts } from '../../shared/personal'
import type { PluginTarget } from '../../shared/plugin-library'
import { COMMAND } from '../../shared/command-types'

export type CapabilityDraftSave = 'Create Agent' | 'Save Agent' | 'Save Team'

export interface PluginDraftState {
  team: TeamDefinition
  member: TeamMember
}

export interface PluginImportTarget extends PluginTarget {
  draft?: {
    saveLabel: CapabilityDraftSave
    read(): PluginDraftState | undefined
    apply(plugins: Plugin[]): void
  }
}

function pluginDefinitionKey(plugin: Plugin): string | null {
  const parsed = pluginSchema.safeParse(plugin)
  if (!parsed.success) return null
  return JSON.stringify(parsed.data, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
        )
      : value,
  )
}

export function samePluginDefinition(left: Plugin, right: Plugin): boolean {
  const key = pluginDefinitionKey(left)
  return key !== null && key === pluginDefinitionKey(right)
}

export function pluginTargetState(
  snapshot: WorkspaceSnapshot,
  target: PluginImportTarget,
): PluginDraftState | undefined {
  const project = workspaceContexts(snapshot).find((entry) => entry.id === target.projectId)
  if (!project) return
  if (target.draft) return target.draft.read()
  const member = project.team.members.find((member) => member.id === target.memberId)
  return member ? { team: project.team, member } : undefined
}

export function pluginTargetError(
  snapshot: WorkspaceSnapshot,
  target: PluginImportTarget | undefined,
): string | null {
  if (!target) return null
  const state = pluginTargetState(snapshot, target)
  if (!state || state.member.id !== target.memberId)
    return 'The original Agent or draft is no longer available. Add to the library only.'
  return null
}

export function selectImportedPlugins(
  team: TeamDefinition,
  member: TeamMember,
  selected: Plugin[],
): PluginDraftState {
  const plugins = new Map(team.plugins.map((plugin) => [plugin.id, plugin]))
  for (const plugin of selected) {
    if (!plugin.enabled) throw new Error(`${plugin.name} is disabled in the library.`)
    const previous = plugins.get(plugin.id)
    if (previous && !samePluginDefinition(previous, plugin))
      throw new Error(
        `${plugin.name} differs from the draft definition. Review the conflict before selecting it.`,
      )
    if (!previous) plugins.set(plugin.id, plugin)
  }
  const next = { ...team, plugins: [...plugins.values()] }
  return {
    team: next,
    member: assignPlugins(
      next,
      member,
      selected.map(({ id }) => id),
      true,
    ),
  }
}

export async function applyImportedPlugins(
  snapshot: WorkspaceSnapshot,
  ids: string[],
  target: PluginImportTarget,
  updateSnapshot: (snapshot: WorkspaceSnapshot) => void,
  setupId?: string,
): Promise<void> {
  const entries = ids.map((id) => {
    const entry = snapshot.settings?.global.plugins.find((entry) => entry.plugin.id === id)
    if (!entry) throw new Error('An imported capability is no longer in the library.')
    return entry.plugin
  })
  const error = pluginTargetError(snapshot, target)
  if (error) throw new Error(error)
  if (target.draft) target.draft.apply(entries)
  else
    updateSnapshot(
      await window.cohort.command({
        type: COMMAND.useLibraryPlugins,
        ids,
        target: { projectId: target.projectId, memberId: target.memberId },
        ...(setupId ? { setupId } : {}),
      }),
    )
}
