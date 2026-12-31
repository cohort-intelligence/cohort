import type { TeamDefinition, TeamMember } from '../../shared/contracts'
import type { ModelProvider } from '../../shared/model-provider'

export function withMemberProvider(
  member: TeamMember,
  provider: TeamMember['provider'],
): TeamMember {
  return { ...member, provider, model: null, reasoningEffort: null, contextTier: undefined }
}

export function withTeamProvider(
  team: TeamDefinition,
  provider: ModelProvider | null,
): TeamDefinition {
  return {
    ...team,
    defaults: { ...team.defaults, provider, model: null },
    members: team.members.map((member) =>
      member.provider ? member : withMemberProvider(member, undefined),
    ),
  }
}
