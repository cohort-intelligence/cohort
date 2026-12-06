import type { Project, TeamDefinition } from '../../shared/contracts'

export interface TeamDraft {
  base: TeamDefinition
  team: TeamDefinition
  configuration: string
  advanced: boolean
  saving: boolean
  error: string | null
}

export type TeamDrafts = Record<string, TeamDraft>

export function createTeamDraft(team: TeamDefinition): TeamDraft {
  return {
    base: team,
    team,
    configuration: JSON.stringify(team, null, 2),
    advanced: false,
    saving: false,
    error: null,
  }
}

export function teamDraftDirty(draft: TeamDraft): boolean {
  return (
    JSON.stringify(draft.team) !== JSON.stringify(draft.base) ||
    (draft.advanced && draft.configuration !== JSON.stringify(draft.base, null, 2))
  )
}

export function teamDraftStale(draft: TeamDraft, team: TeamDefinition): boolean {
  return JSON.stringify(draft.base) !== JSON.stringify(team)
}

export function reconcileTeamDrafts(
  drafts: TeamDrafts,
  projects: Pick<Project, 'id' | 'team'>[],
): TeamDrafts {
  const next: TeamDrafts = {}
  let changed = false
  for (const project of projects) {
    const draft = drafts[project.id]
    if (!draft) continue
    next[project.id] =
      !draft.saving && !teamDraftDirty(draft) && teamDraftStale(draft, project.team)
        ? createTeamDraft(project.team)
        : draft
    changed ||= next[project.id] !== draft
  }
  return changed || Object.keys(next).length !== Object.keys(drafts).length ? next : drafts
}
