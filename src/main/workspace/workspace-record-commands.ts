import { randomUUID } from 'node:crypto'

import { relative } from 'node:path'

import { ATTACHMENT_LIMITS, contextSelectionKey } from '../../shared/attachments'
import {
  type Discussion,
  type PersistentState,
  type Project,
  type TeamMember,
  type WorkspaceCommand,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { projectDirectory } from '../../shared/project-workspace'

import { DISCUSSION_STATUS, DISCUSSION_TITLE_SOURCE } from '../../shared/conversation-values'

import { ApprovalBroker } from '../approvals/approval-broker'

import { ToolServices } from '../tools/services'
import { toolProjectId, toolSessionId } from '../storage/paths'

import { projectPath, readProjectFile } from '../projects/project-files'

import { AttachmentStore } from './attachment-store'
import { isPersonal, PERSONAL_SPACE_ID } from '../../shared/personal'
import { DISCUSSION_LIMITS } from '../../shared/conversation-values'

type ConversationRecordCommand = Extract<
  WorkspaceCommand,
  {
    type:
      | typeof COMMAND.createDiscussion
      | typeof COMMAND.startInstant
      | typeof COMMAND.renameDiscussion
      | typeof COMMAND.archiveDiscussion
      | typeof COMMAND.deleteDiscussion
      | typeof COMMAND.revokeToolApprovals
      | typeof COMMAND.setToolMode
      | typeof COMMAND.selectMember
      | typeof COMMAND.setContext
      | typeof COMMAND.saveKnowledge
  }
>
const recordCommands = new Set<WorkspaceCommand['type']>([
  COMMAND.createDiscussion,
  COMMAND.startInstant,
  COMMAND.renameDiscussion,
  COMMAND.archiveDiscussion,
  COMMAND.deleteDiscussion,
  COMMAND.revokeToolApprovals,
  COMMAND.setToolMode,
  COMMAND.selectMember,
  COMMAND.setContext,
  COMMAND.saveKnowledge,
])
export function isConversationRecordCommand(
  command: WorkspaceCommand,
): command is ConversationRecordCommand {
  return recordCommands.has(command.type)
}
interface ConversationRecordsContext {
  state(): Pick<
    PersistentState,
    'discussions' | 'knowledge' | 'activeProjectId' | 'activities' | 'executions' | 'checks'
  >
  project(id: string): Project
  discussion(id: string): Discussion
  member(project: Project, id: string): TeamMember
  coordinator(project: Project): TeamMember
  busyDiscussion(discussion: Discussion): void
  activity(
    projectId: string,
    discussionId: string,
    runId: string | null,
    memberId: string,
    label: string,
    detail: string,
  ): void
  attachments: AttachmentStore
  grants: ToolServices['grants']
  approvals: ApprovalBroker
  persist(): Promise<void>
  removeSession(projectId: string, discussionId: string): Promise<void>
}
export function newDiscussion(
  project: Project,
  coordinator: TeamMember,
  title?: string,
): Discussion {
  const now = Date.now()
  return {
    id: randomUUID(),
    projectId: project.id,
    title: title ?? (isPersonal(project) ? 'New chat' : 'tab'),
    titleSource:
      title === undefined ? DISCUSSION_TITLE_SOURCE.pending : DISCUSSION_TITLE_SOURCE.user,
    memberId: coordinator.id,
    createdAt: now,
    updatedAt: now,
    archived: false,
    contextFiles: [],
    messages: [],
    status: DISCUSSION_STATUS.idle,
    error: null,
  }
}

export async function performConversationRecordCommand(
  command: ConversationRecordCommand,
  context: ConversationRecordsContext,
): Promise<void> {
  switch (command.type) {
    case COMMAND.startInstant:
    case COMMAND.createDiscussion: {
      const fresh = command.type === COMMAND.startInstant
      const project = context.project(fresh ? PERSONAL_SPACE_ID : command.projectId)
      const state = context.state()
      const title = command.type === COMMAND.createDiscussion ? command.title : undefined
      if (isPersonal(project)) {
        const existing = state.discussions.filter(
          (item) => item.projectId === project.id && !item.archived,
        )
        if (!fresh && existing.some((item) => !item.messages.length)) return
        const discarded = new Set(
          fresh
            ? existing
                .filter(
                  (item) =>
                    !item.messages.length &&
                    item.status === DISCUSSION_STATUS.idle &&
                    ![...state.activities, ...state.executions, ...state.checks].some(
                      (record) => record.discussionId === item.id,
                    ),
                )
                .map((item) => item.id)
            : [],
        )
        if (existing.length - discarded.size >= DISCUSSION_LIMITS.active)
          throw new Error('Archive an Instant conversation before creating another one.')
        if (discarded.size)
          state.discussions = state.discussions.filter((item) => !discarded.has(item.id))
      }
      state.discussions.push(newDiscussion(project, context.coordinator(project), title))
      if (fresh) state.activeProjectId = null
      return
    }
    case COMMAND.renameDiscussion: {
      const discussion = context.discussion(command.discussionId)
      discussion.title = command.title
      discussion.titleSource = DISCUSSION_TITLE_SOURCE.user
      discussion.updatedAt = Date.now()
      return
    }
    case COMMAND.archiveDiscussion: {
      const discussion = context.discussion(command.discussionId)
      context.busyDiscussion(discussion)
      discussion.archived = true
      discussion.updatedAt = Date.now()
      return
    }
    case COMMAND.deleteDiscussion: {
      const discussion = context.discussion(command.discussionId)
      context.busyDiscussion(discussion)
      const state = context.state()
      const previous = {
        discussions: state.discussions,
        executions: state.executions,
        checks: state.checks,
        activities: state.activities,
        knowledge: state.knowledge,
      }
      state.discussions = state.discussions.filter((item) => item.id !== discussion.id)
      state.executions = state.executions.filter((item) => item.discussionId !== discussion.id)
      state.checks = state.checks.filter((item) => item.discussionId !== discussion.id)
      state.activities = state.activities.filter((item) => item.discussionId !== discussion.id)
      state.knowledge = state.knowledge.filter((item) => item.discussionId !== discussion.id)
      try {
        // Persist updated repository metadata before removing files on disk so a crash cannot
        // leave a session ID in repo.json pointing to a missing history.json.
        await context.persist()
      } catch (error) {
        state.discussions = previous.discussions
        state.executions = previous.executions
        state.checks = previous.checks
        state.activities = previous.activities
        state.knowledge = previous.knowledge
        throw error
      }
      await context.grants.remove(toolSessionId(discussion.projectId, discussion.id))
      await context.removeSession(discussion.projectId, discussion.id)
      return
    }
    case COMMAND.revokeToolApprovals: {
      const discussion = context.discussion(command.discussionId)
      await context.grants.revoke(
        command.scope === 'project'
          ? toolProjectId(discussion.projectId)
          : toolSessionId(discussion.projectId, discussion.id),
        command.toolId,
      )
      context.activity(
        discussion.projectId,
        discussion.id,
        null,
        discussion.memberId,
        'Tool approvals revoked',
        `${command.scope ?? 'discussion'}: ${
          command.toolId ??
          (command.scope === 'project'
            ? 'All saved project tool approvals were revoked.'
            : 'All saved discussion tool approvals were revoked; Allow all was disabled.')
        }`,
      )
      return
    }
    case COMMAND.setToolMode: {
      const discussion = context.discussion(command.discussionId)
      if (discussion.archived) throw new Error('Archived discussions are read-only.')
      await context.grants.setMode(toolSessionId(discussion.projectId, discussion.id), command.mode)
      context.activity(
        discussion.projectId,
        discussion.id,
        null,
        discussion.memberId,
        'Tool permission mode changed',
        command.mode === 'allow_all'
          ? 'Allow all enabled tools for this discussion. Deny rules and disabled tools still apply; questions require their own responses. This is not an OS sandbox.'
          : 'Manual: apply saved tool grants and configured permissions; ask when needed.',
      )
      await context.approvals.reconsider()
      return
    }
    case COMMAND.selectMember: {
      const discussion = context.discussion(command.discussionId)
      context.member(context.project(discussion.projectId), command.memberId)
      discussion.memberId = command.memberId
      discussion.updatedAt = Date.now()
      return
    }
    case COMMAND.setContext: {
      const discussion = context.discussion(command.discussionId)
      context.busyDiscussion(discussion)
      const project = context.project(discussion.projectId)
      if (isPersonal(project) && command.paths.length)
        throw new Error(
          'Open a project to attach source paths. Instant chats accept selected text files through Context.',
        )
      const currentIds = discussion.contextAttachments?.map((attachment) => attachment.id) ?? []
      const expectedContext = command.expectedContext
        ? contextSelectionKey(command.expectedContext.paths, command.expectedContext.attachmentIds)
        : undefined
      const assertExpectedContext = (): void => {
        if (
          expectedContext !== undefined &&
          contextSelectionKey(
            discussion.contextFiles,
            (discussion.contextAttachments ?? []).map((attachment) => attachment.id),
          ) !== expectedContext
        )
          throw new Error(
            'Context changed while you were choosing files. Reset to the saved selection before applying.',
          )
      }
      assertExpectedContext()
      const attachments = await context.attachments.resolve(
        toolSessionId(project.id, discussion.id),
        command.attachmentIds ?? currentIds,
        'file',
      )
      if (attachments.length + new Set(command.paths).size > ATTACHMENT_LIMITS.count)
        throw new Error('Select at most 20 Context files.')
      const paths = await Promise.all(
        command.paths.map(async (path) => {
          const directory = projectDirectory(project)
          const absolute = await projectPath(directory, path)
          await readProjectFile(directory, path)
          return relative(directory, absolute).replaceAll('\\', '/')
        }),
      )
      context.busyDiscussion(discussion)
      assertExpectedContext()
      discussion.contextFiles = [...new Set(paths)]
      discussion.contextAttachments = attachments
      discussion.updatedAt = Date.now()
      return
    }
    case COMMAND.saveKnowledge: {
      if (isPersonal(context.project(command.projectId)))
        throw new Error('Project knowledge is not available in Instant chat.')
      if (
        command.discussionId &&
        context.discussion(command.discussionId).projectId !== command.projectId
      ) {
        throw new Error('Knowledge must belong to the selected project discussion.')
      }
      if (command.supersedes) {
        const previous = context.state().knowledge.find((item) => item.id === command.supersedes)
        if (
          !previous ||
          previous.projectId !== command.projectId ||
          previous.discussionId !== command.discussionId
        ) {
          throw new Error('Supersession must reference knowledge in the same project and scope.')
        }
        if (context.state().knowledge.some((item) => item.supersedes === previous.id)) {
          throw new Error('This knowledge is already superseded. Revise its active successor.')
        }
      }
      context.state().knowledge.push({
        id: randomUUID(),
        projectId: command.projectId,
        discussionId: command.discussionId,
        content: command.content,
        supersedes: command.supersedes,
        createdAt: Date.now(),
      })
      return
    }
  }
}
