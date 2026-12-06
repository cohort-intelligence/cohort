import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { Project, WorkspaceSnapshot } from '../../shared/contracts'
import {
  createTeamDraft,
  reconcileTeamDrafts,
  type TeamDraft,
  type TeamDrafts,
} from './team-drafts'

export function teamDraftBinding(
  drafts: TeamDrafts,
  setDrafts: Dispatch<SetStateAction<TeamDrafts>>,
  project: Project,
) {
  const key = project.id
  return {
    draft: drafts[key] ?? createTeamDraft(project.team),
    changeDraft: (update: (current: TeamDraft) => TeamDraft): void =>
      setDrafts((current) => ({
        ...current,
        [key]: update(current[key] ?? createTeamDraft(project.team)),
      })),
  }
}

export function useTeamDraftCache(snapshot: WorkspaceSnapshot | null) {
  const [drafts, setDrafts] = useState<TeamDrafts>({})
  useEffect(() => {
    if (snapshot) setDrafts((current) => reconcileTeamDrafts(current, snapshot.projects))
  }, [snapshot?.projects])
  return (project: Project) => teamDraftBinding(drafts, setDrafts, project)
}
