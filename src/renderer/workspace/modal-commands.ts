import type { Discussion, Project, TeamMember, WorkspaceCommand } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { MEMBER_ROLE } from '../../shared/team-values'

export type WorkspaceModal =
  | { kind: 'rename'; title: string; discussionId: string }
  | { kind: 'archive'; discussionId: string }
  | { kind: 'delete-discussion'; discussionId: string; projectId: string; title: string }
  | { kind: 'remove-agent'; projectId: string; memberId: string; name: string }

export function modalCommand(
  modal: WorkspaceModal,
  projects: readonly Project[] = [],
): WorkspaceCommand | null {
  if (modal.kind === 'rename')
    return { type: COMMAND.renameDiscussion, discussionId: modal.discussionId, title: modal.title }
  if (modal.kind === 'archive')
    return { type: COMMAND.archiveDiscussion, discussionId: modal.discussionId }
  if (modal.kind === 'delete-discussion')
    return { type: COMMAND.deleteDiscussion, discussionId: modal.discussionId }
  const project = projects.find((item) => item.id === modal.projectId)
  const target = project?.team.members.find((member) => member.id === modal.memberId)
  if (!project || !target || target.role === MEMBER_ROLE.coordinator) return null
  return {
    type: COMMAND.saveTeam,
    projectId: project.id,
    team: {
      ...project.team,
      members: project.team.members.filter((member) => member.id !== modal.memberId),
    },
    acknowledgePluginRisk: true,
  }
}

export function renameDiscussionModal(
  discussion: Discussion,
): Extract<WorkspaceModal, { kind: 'rename' }> {
  return { kind: 'rename', title: discussion.title, discussionId: discussion.id }
}

export function deleteDiscussionModal(
  discussion: Discussion,
): Extract<WorkspaceModal, { kind: 'delete-discussion' }> {
  return {
    kind: 'delete-discussion',
    discussionId: discussion.id,
    projectId: discussion.projectId,
    title: discussion.title,
  }
}

export function removeAgentModal(
  projectId: string,
  member: TeamMember,
): Extract<WorkspaceModal, { kind: 'remove-agent' }> {
  return { kind: 'remove-agent', projectId, memberId: member.id, name: member.name }
}
