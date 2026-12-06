import type { Project, TeamDefinition, TeamMember } from './contracts'
import { agentRuntimeSettings, effectiveAgentTools, effectiveProvider } from './agent-settings'
import type { ModelProvider } from './model-provider'

interface AgentConfiguration {
  member: TeamMember
  plugins: TeamDefinition['plugins']
  defaultPlugins: string[]
  inheritedProvider: ModelProvider | null
  tools: TeamDefinition['tools']
}

export interface AgentCardDraft {
  base: AgentConfiguration
  value: AgentConfiguration
  saving: boolean
  error: string | null
}

export type AgentCardDrafts = Record<string, AgentCardDraft>

function serializeConfiguration(configuration: unknown): string {
  return JSON.stringify(configuration, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
        )
      : value,
  )
}

export function agentDraftKey(projectId: string, memberId: string): string {
  return JSON.stringify([projectId, memberId])
}

function configuration(team: TeamDefinition, member: TeamMember): AgentConfiguration {
  return {
    member,
    plugins: team.plugins,
    defaultPlugins: team.defaults.plugins,
    inheritedProvider: member.provider ? null : effectiveProvider(team, member),
    tools: effectiveAgentTools(team, member).settings,
  }
}

export function createAgentCardDraft(team: TeamDefinition, member: TeamMember): AgentCardDraft {
  const saved = configuration(team, member)
  return { base: saved, value: saved, saving: false, error: null }
}

export function agentDraftDirty(draft: AgentCardDraft): boolean {
  return serializeConfiguration(draft.value) !== serializeConfiguration(draft.base)
}

export function agentDraftStale(
  draft: AgentCardDraft,
  team: TeamDefinition,
  member: TeamMember,
): boolean {
  return serializeConfiguration(draft.base) !== serializeConfiguration(configuration(team, member))
}

export function agentRuntimeDraftDirty(draft: AgentCardDraft): boolean {
  return (
    serializeConfiguration(agentRuntimeSettings(draft.value.member)) !==
    serializeConfiguration(agentRuntimeSettings(draft.base.member))
  )
}

export function agentRuntimeDraftStale(
  draft: AgentCardDraft,
  team: TeamDefinition,
  member: TeamMember,
): boolean {
  const saved = configuration(team, member)
  const runtime = (value: AgentConfiguration) => ({
    ...agentRuntimeSettings(value.member),
    inheritedProvider: value.inheritedProvider,
  })
  return serializeConfiguration(runtime(draft.base)) !== serializeConfiguration(runtime(saved))
}

export function syncAgentRuntimeDraft(
  draft: AgentCardDraft,
  team: TeamDefinition,
  member: TeamMember,
): AgentCardDraft {
  const saved = configuration(team, member)
  const sync = (value: AgentConfiguration): AgentConfiguration => ({
    ...value,
    member: { ...value.member, ...agentRuntimeSettings(member) },
    inheritedProvider: saved.inheritedProvider,
  })
  return { ...draft, base: sync(draft.base), value: sync(draft.value), error: null }
}

export function reconcileAgentCardDrafts(
  drafts: AgentCardDrafts,
  projects: Pick<Project, 'id' | 'team'>[],
): AgentCardDrafts {
  const next: AgentCardDrafts = {}
  let changed = false
  for (const project of projects) {
    for (const member of project.team.members) {
      const key = agentDraftKey(project.id, member.id)
      const draft = drafts[key]
      if (!draft) continue
      next[key] =
        !draft.saving && !agentDraftDirty(draft) && agentDraftStale(draft, project.team, member)
          ? createAgentCardDraft(project.team, member)
          : draft
      changed ||= next[key] !== draft
    }
  }
  return changed || Object.keys(next).length !== Object.keys(drafts).length ? next : drafts
}
