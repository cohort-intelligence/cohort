import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { Project, TeamMember, WorkspaceSnapshot } from '../../shared/contracts'
import { workspaceContexts } from '../../shared/personal'
import {
  agentDraftKey,
  createAgentCardDraft,
  reconcileAgentCardDrafts,
  type AgentCardDraft,
  type AgentCardDrafts,
} from '../../shared/agent-drafts'

export function agentDraftBinding(
  drafts: AgentCardDrafts,
  setDrafts: Dispatch<SetStateAction<AgentCardDrafts>>,
  project: Project,
  member: TeamMember,
) {
  // Save settlement must update the originating Card even after navigation unmounts it.
  const key = agentDraftKey(project.id, member.id)
  return {
    draft: drafts[key] ?? createAgentCardDraft(project.team, member),
    changeDraft: (update: (current: AgentCardDraft) => AgentCardDraft): void =>
      setDrafts((current) => ({
        ...current,
        [key]: update(current[key] ?? createAgentCardDraft(project.team, member)),
      })),
  }
}

export function useAgentDraftCache(snapshot: WorkspaceSnapshot | null) {
  const [drafts, setDrafts] = useState<AgentCardDrafts>({})
  useEffect(() => {
    if (!snapshot) return
    setDrafts((current) => reconcileAgentCardDrafts(current, workspaceContexts(snapshot)))
  }, [snapshot?.projects, snapshot?.personal])
  return (project: Project, member: TeamMember) =>
    agentDraftBinding(drafts, setDrafts, project, member)
}
