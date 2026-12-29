import { z } from 'zod'
import type { Discussion, Message, Project, TeamMember, WorkspaceSnapshot } from './contracts'
import { MESSAGE_ROLE } from './conversation-values'
import { MEMBER_ROLE } from './team-values'
import { ATTACHMENT_LIMITS, attachmentSchema, linkAttachmentSchema } from './attachments'
import { isPersonal, workspaceContexts } from './personal'
import { projectDirectory } from './project-workspace'

const selectionSchema = z.object({
  discussionId: z.string().nullable(),
  memberId: z.string().nullable(),
  directoryDiscussions: z.record(z.string(), z.string()).optional(),
})
export const workspaceViewSchema = z
  .object({
    version: z.literal(2),
    projects: z.record(z.string(), selectionSchema),
    drafts: z.record(z.string(), z.string()),
    scrolls: z.record(z.string(), z.number()),
    imageDrafts: z.record(z.string(), z.array(attachmentSchema)).optional(),
    linkDrafts: z
      .record(z.string(), z.array(linkAttachmentSchema).max(ATTACHMENT_LIMITS.count))
      .optional(),
    lastProjectId: z.string().nullable().optional(),
  })
  .strict()
export type WorkspaceView = z.infer<typeof workspaceViewSchema>

export function emptyWorkspaceView(): WorkspaceView {
  return { version: 2, projects: {}, drafts: {}, scrolls: {} }
}

export function parseWorkspaceView(content: string): WorkspaceView {
  return workspaceViewSchema.parse(JSON.parse(content))
}

export function conversationKey(projectId: string, discussionId: string, memberId: string): string {
  return JSON.stringify([projectId, discussionId, memberId])
}

export function agentTabs(members: TeamMember[], selectedId: string | null | undefined) {
  const ids = members.map((member) => member.id)
  return {
    ids,
    activeId:
      selectedId && ids.includes(selectedId)
        ? selectedId
        : (members.find((member) => member.role === MEMBER_ROLE.coordinator)?.id ?? ids[0] ?? null),
  }
}

type Selection = z.infer<typeof selectionSchema>

export function selectedDiscussion(project: Project, discussions: Discussion[], saved?: Selection) {
  if (isPersonal(project)) {
    return (
      discussions.find((item) => item.id === saved?.discussionId) ??
      discussions.find((item) => !item.archived && !item.messages.length)
    )
  }
  const remembered = saved?.directoryDiscussions?.[projectDirectory(project)]
  return (
    discussions.find((item) => item.id === (remembered ?? saved?.discussionId)) ??
    discussions.find((item) => !item.archived) ??
    discussions[0]
  )
}

export function discussionSelection(
  project: Project,
  saved: Selection | undefined,
  discussionId: string | null,
  memberId: string | null,
): Selection {
  const directory = projectDirectory(project)
  let directoryDiscussions = saved?.directoryDiscussions
  if (
    !isPersonal(project) &&
    directory &&
    discussionId &&
    directoryDiscussions?.[directory] !== discussionId
  ) {
    directoryDiscussions = { ...directoryDiscussions, [directory]: discussionId }
  }
  return { discussionId, memberId, ...(directoryDiscussions ? { directoryDiscussions } : {}) }
}

export function reconcileWorkspaceView(
  state: WorkspaceView,
  snapshot: WorkspaceSnapshot,
): WorkspaceView {
  let projects = state.projects
  for (const project of workspaceContexts(snapshot)) {
    const discussions = snapshot.discussions.filter((item) => item.projectId === project.id)
    const saved = state.projects[project.id]
    const selected = selectedDiscussion(project, discussions, saved)
    const selection = discussionSelection(
      project,
      saved,
      selected?.id ?? null,
      agentTabs(project.team.members, saved?.memberId ?? selected?.memberId).activeId,
    )
    if (
      saved?.discussionId === selection.discussionId &&
      saved?.memberId === selection.memberId &&
      saved.directoryDiscussions === selection.directoryDiscussions
    )
      continue
    if (projects === state.projects) projects = { ...projects }
    projects[project.id] = selection
  }
  const activeProjectId =
    snapshot.activeProjectId &&
    snapshot.projects.some((project) => project.id === snapshot.activeProjectId)
      ? snapshot.activeProjectId
      : null
  const lastProjectId =
    activeProjectId ??
    (state.lastProjectId && snapshot.projects.some((project) => project.id === state.lastProjectId)
      ? state.lastProjectId
      : state.lastProjectId === undefined
        ? undefined
        : null)
  const changedLastProject = lastProjectId !== state.lastProjectId
  if (projects === state.projects && !changedLastProject) return state
  return {
    ...state,
    projects,
    ...(lastProjectId !== undefined ? { lastProjectId } : {}),
  }
}

export function messageRecipient(discussion: Discussion, index: number): string {
  const message = discussion.messages[index]!
  return message.recipientId ?? message.memberId ?? discussion.memberId
}

export function agentMessages(discussion: Discussion, memberId: string): Message[] {
  return discussion.messages.filter((message, index) =>
    message.role === MESSAGE_ROLE.assistant
      ? message.memberId === memberId
      : messageRecipient(discussion, index) === memberId,
  )
}
