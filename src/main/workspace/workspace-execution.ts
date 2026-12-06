import { uniqueAttachments } from '../../shared/attachments'
import { effectivePluginIds, effectiveProvider } from '../../shared/agent-settings'
import { mkdir } from 'node:fs/promises'
import { isPersonal } from '../../shared/personal'
import {
  errorMessage,
  teamSchema,
  type Activity,
  type AgentRun,
  type Discussion,
  type Message,
  type PersistentState,
  type Project,
  type SourceWorkspace,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import {
  INPUT_MESSAGE_ID_SEPARATOR,
  nextTimelineSequence,
  userInputId,
} from '../../shared/conversation-timeline'
import {
  DISCUSSION_STATUS,
  DISCUSSION_LIMITS,
  DISCUSSION_TITLE_SOURCE,
  INPUT_SOURCE,
  MESSAGE_KIND,
  MESSAGE_ROLE,
  MESSAGE_STATUS,
} from '../../shared/conversation-values'
import {
  projectDirectory,
  sameWorkspaceTarget,
  workspaceLabel,
} from '../../shared/project-workspace'
import { ACTIVITY_STATUS, AGENT_RUN_OWNER, AGENT_RUN_PHASE } from '../../shared/runtime-values'
import { buildCompactionPrompt, buildSkillInvocationPrompt } from '../../shared/slash-commands'
import { MEMBER_ROLE, PLUGIN_TYPE } from '../../shared/team-values'
import { AgentInvocation } from '../agents/agent-invocation'
import type { Harness } from '../agents/interfaces/invocation'
import {
  conversationKey,
  memberHistory,
  message,
  messagePrefix,
  checkDiscussionProvider,
} from '../agents/invocation-history'
import type { Operation, OperationRegistry } from '../agents/operations'
import { InterruptedRun } from '../agents/runtime/errors'
import type { ApprovalBroker } from '../approvals/approval-broker'
import { inspectProject } from '../projects/project-files'
import { toolSessionId } from '../storage/paths'
import type { ToolServices } from '../tools/services'
import type { AttachmentStore } from './attachment-store'
import {
  discussionKnowledge,
  readConversationContext,
  readImportedContext,
} from './conversation-context'
import { WorkspaceDelegation, type AgentRunRequest } from './workspace-delegation'
import { WorkspaceProjectChecks } from './workspace-project-checks'
import type { WorkspaceSources } from './workspace-sources'
import type { WorkspaceTeamSettings } from './workspace-team-settings'
import type { WorkspaceAgentSetup } from './workspace-agent-setup'
import type { WorkspacePlugins } from './workspace-plugins'

interface WorkspaceExecutionServices {
  directory: string
  harness: Harness
  operations: OperationRegistry
  approvals: ApprovalBroker
  sources: WorkspaceSources
  teamSettings: WorkspaceTeamSettings
  agentSetup: WorkspaceAgentSetup
  attachmentStore: AttachmentStore
  toolServices: ToolServices
}

interface WorkspaceExecutionHost {
  state(): Pick<PersistentState, 'knowledge' | 'activities' | 'executions' | 'checks'>
  project(id: string): Project
  discussion(id: string): Discussion
  closing(): boolean
  storageError(): string | null
  connect(): Promise<WorkspaceSnapshot>
  activity(
    projectId: string,
    discussionId: string,
    runId: string | null,
    memberId: string,
    label: string,
    detail: string,
    status?: Activity['status'],
    metadata?: Pick<Activity, 'agentCreation' | 'agentUpdate'>,
  ): void
  changed(streaming?: boolean): void
  publish(): void
  persist(): Promise<void>
  proposePluginSetup: WorkspacePlugins['propose']
  observeMcpIssue: WorkspacePlugins['observeIssue']
  track<T>(work: Promise<T>): Promise<T>
}

export class WorkspaceExecution {
  private readonly checks: WorkspaceProjectChecks
  private readonly delegation: WorkspaceDelegation

  constructor(
    private readonly services: WorkspaceExecutionServices,
    private readonly host: WorkspaceExecutionHost,
  ) {
    this.checks = new WorkspaceProjectChecks(services, {
      project: (id) => host.project(id),
      checks: () => host.state().checks,
      checkStopped: (operation) => this.checkStopped(operation),
      activity: (...args) => host.activity(...args),
      changed: (streaming) => host.changed(streaming),
      persist: () => host.persist(),
    })
    this.delegation = new WorkspaceDelegation(
      {
        operations: services.operations,
        approvals: services.approvals,
        sources: services.sources,
        teamSettings: services.teamSettings,
        agentSetup: services.agentSetup,
        attachmentStore: services.attachmentStore,
        toolServices: services.toolServices,
        checks: this.checks,
      },
      {
        state: () => host.state(),
        project: (id) => host.project(id),
        discussion: (id) => host.discussion(id),
        checkStopped: (operation) => this.checkStopped(operation),
        activity: (...args) => host.activity(...args),
        persist: () => host.persist(),
        proposePluginSetup: (...args) => host.proposePluginSetup(...args),
        run: (request) => this.run(request),
      },
    )
  }

  stopDiscussion(discussion: Discussion, memberId?: string): void {
    const operations = [...this.services.operations.values()].filter((operation) =>
      memberId
        ? operation.projectId === discussion.projectId &&
          [...this.services.operations.agentLeases()].some(
            (lease) => lease.operationId === operation.id && lease.memberId === memberId,
          )
        : operation.discussionId === discussion.id,
    )
    for (const operation of operations) {
      this.stopOperation(operation)
      this.updateDiscussionStatus(this.host.discussion(operation.discussionId))
    }
  }

  private ownedOperation(
    projectId: string,
    discussionId: string,
    member: TeamMember,
    owner: AgentRun['owner'],
    phase: AgentRun['phase'],
  ): Operation {
    const source = this.services.sources.operationSource(projectId)
    const operation = this.services.operations.createOwned(
      projectId,
      discussionId,
      member,
      owner,
      phase,
    )
    this.pinOperation(operation, source)
    return operation
  }

  private pinOperation(operation: Operation, workspace: SourceWorkspace | undefined): void {
    operation.sourceWorkspace = workspace
    operation.sourceAccess = true
    this.services.sources.syncSourceMonitor()
  }

  checkStopped(operation: Operation): void {
    if (operation.sourceError) throw new Error(operation.sourceError)
    if (operation.controller.signal.aborted || this.host.closing()) throw new InterruptedRun()
  }

  private launch(
    operation: Operation,
    work: () => Promise<void>,
    failed: (error: unknown) => void,
  ): void {
    operation.promise = (async () => {
      try {
        await this.host.persist()
        const storageError = this.host.storageError()
        if (storageError) throw new Error(storageError)
        this.checkStopped(operation)
        await work()
      } catch (error) {
        failed(error)
        this.host.activity(
          operation.projectId,
          operation.discussionId,
          null,
          operation.memberId ?? this.host.discussion(operation.discussionId).memberId,
          operation.controller.signal.aborted ? 'Operation interrupted' : 'Operation failed',
          errorMessage(error),
          ACTIVITY_STATUS.failed,
        )
        if (
          !operation.controller.signal.aborted &&
          !this.host.closing() &&
          operation.memberId &&
          !operation.coordinatorHandled
        ) {
          const member = this.services.teamSettings.member(
            this.host.project(operation.projectId),
            operation.memberId,
          )
          if (member.role !== MEMBER_ROLE.coordinator) {
            try {
              await this.delegation.coordinate(
                operation,
                member,
                `Unexpected failure: ${errorMessage(error)}`,
              )
            } catch (recoveryError) {
              const detail = `${errorMessage(error)}\nCoordinator recovery failed: ${errorMessage(recoveryError)}`
              this.host.discussion(operation.discussionId).error = detail
            }
          }
        }
      } finally {
        operation.acceptingInputs = false
        for (const id of operation.pendingInputs) {
          const input = this.host
            .discussion(operation.discussionId)
            .messages.find((item) => item.id === id)
          if (input) {
            input.queued = false
            input.status = MESSAGE_STATUS.interrupted
          }
        }
        operation.pendingInputs.length = 0
        this.services.approvals.release(operation.id)
        await Promise.allSettled([...operation.children.keys()])
        await Promise.allSettled([...operation.aborts.keys()])
        await this.host.persist()
        this.services.operations.remove(operation.id)
        this.services.sources.syncSourceMonitor()
        for (const lease of [...this.services.operations.agentLeases()])
          if (lease.operationId === operation.id)
            this.services.operations.releaseAgent(operation, lease.memberId)
        this.updateDiscussionStatus(this.host.discussion(operation.discussionId))
        this.host.publish()
      }
    })()
  }

  stopOperation(operation: Operation): void {
    operation.controller.abort()
    this.services.approvals.release(operation.id)
    this.services.sources.syncSourceMonitor()
  }

  private updateDiscussionStatus(discussion: Discussion, ignoringOperationId?: string): void {
    const active = [...this.services.operations.values()].filter(
      (operation) =>
        operation.id !== ignoringOperationId && operation.discussionId === discussion.id,
    )
    discussion.status = !active.length
      ? DISCUSSION_STATUS.idle
      : active.every((operation) => operation.controller.signal.aborted)
        ? DISCUSSION_STATUS.stopping
        : DISCUSSION_STATUS.running
  }

  async send(
    discussion: Discussion,
    content: string,
    memberId?: string,
    attachmentIds: string[] = [],
    submissionId?: string,
    skillId?: string,
  ): Promise<void> {
    if (discussion.archived) throw new Error('Archived discussions are read-only records.')
    const project = this.host.project(discussion.projectId)
    teamSchema.parse(project.team)
    const member = this.services.teamSettings.member(project, memberId ?? discussion.memberId)
    let skillInvocation: Message['skillInvocation']
    if (skillId) {
      const assigned = effectivePluginIds(project.team, member)
      const skill = project.team.plugins.find(
        (plugin) =>
          plugin.id === skillId &&
          plugin.type === PLUGIN_TYPE.skill &&
          plugin.enabled &&
          assigned.has(plugin.id),
      )
      if (!skill) throw new Error('The requested Skill is not enabled for this Agent.')
      skillInvocation = { id: skill.id, name: skill.name }
    }
    checkDiscussionProvider(
      this.host.state().executions,
      discussion.id,
      member.id,
      effectiveProvider(project.team, member),
    )
    const attachments = await this.services.attachmentStore.resolve(
      toolSessionId(project.id, discussion.id),
      attachmentIds,
      'image',
    )
    const findActive = () =>
      [...this.services.operations.values()].find(
        (item) =>
          item.acceptingInputs &&
          !item.controller.signal.aborted &&
          item.projectId === project.id &&
          item.discussionId === discussion.id &&
          item.memberId === member.id,
      )
    if (!findActive() && !isPersonal(project)) {
      this.services.sources.operationSource(project.id)
      await this.services.sources.scan(project)
    }
    if (submissionId && discussion.messages.some((item) => userInputId(item) === submissionId))
      throw new Error('This message submission has already been accepted.')
    const active = findActive()
    if (active) {
      this.checkStopped(active)
      if (
        active.sourceWorkspace &&
        (!project.workspace ||
          !sameWorkspaceTarget(active.sourceWorkspace, project.workspace) ||
          active.sourceWorkspace.head !== project.workspace.head)
      )
        throw new Error(
          'The active discussion is working in another workspace. Return there before adding instructions, or start a new discussion.',
        )
    }
    const operation =
      active ??
      this.ownedOperation(
        project.id,
        discussion.id,
        member,
        AGENT_RUN_OWNER.user,
        AGENT_RUN_PHASE.discussion,
      )
    operation.acceptingInputs = true
    const input = message(null, MESSAGE_ROLE.user, content, member.id, INPUT_SOURCE.user)
    const key = conversationKey(
      project.id,
      discussion.id,
      member.id,
      AGENT_RUN_PHASE.discussion,
      undefined,
      operation.sourceWorkspace?.id,
    )
    input.id = `${messagePrefix(key)}${INPUT_MESSAGE_ID_SEPARATOR}${submissionId ?? input.id}`
    input.queued = true
    if (skillInvocation) input.skillInvocation = skillInvocation
    if (attachments.length) input.attachments = attachments
    input.sequence = nextTimelineSequence(discussion.messages, this.host.state().activities)
    discussion.messages.push(input)
    if (isPersonal(project) && discussion.titleSource === DISCUSSION_TITLE_SOURCE.pending) {
      discussion.title =
        content.trim().replace(/\s+/g, ' ').slice(0, DISCUSSION_LIMITS.title) ||
        (skillInvocation ? `/${skillInvocation.name}`.slice(0, DISCUSSION_LIMITS.title) : '') ||
        'Image conversation'
      discussion.titleSource = DISCUSSION_TITLE_SOURCE.user
    }
    operation.pendingInputs.push(input.id)
    discussion.status = DISCUSSION_STATUS.running
    discussion.error = null
    discussion.updatedAt = Date.now()
    if (active) {
      await this.host.persist()
      return
    }
    this.launch(
      operation,
      async () => {
        const directory = isPersonal(project)
          ? this.services.toolServices.paths.discussionScratch(project.id, discussion.id)
          : (operation.sourceWorkspace?.path ?? projectDirectory(project))
        if (isPersonal(project)) await mkdir(directory, { recursive: true, mode: 0o700 })
        while (operation.pendingInputs.length) {
          this.checkStopped(operation)
          const nextId = operation.pendingInputs.shift()!
          const next = discussion.messages.find((item) => item.id === nextId)!
          next.queued = false
          operation.currentImages = next.attachments ?? []
          const history = memberHistory(
            discussion.messages.filter((item) => item.id !== next.id),
            member.id,
            key,
          )
          operation.attachments = uniqueAttachments([
            ...(next.attachments ?? []),
            ...history
              .flatMap((item) => item.attachments ?? [])
              .filter((item) => item.kind === 'image'),
            ...(discussion.contextAttachments ?? []),
          ])
          if (!isPersonal(project)) await this.services.sources.inspectSource(project, directory)
          await this.services.sources.validateSource(operation)
          const context = isPersonal(project)
            ? await readImportedContext(
                this.services.attachmentStore,
                discussion,
                discussion.contextAttachments ?? [],
              )
            : await readConversationContext(this.services.attachmentStore, discussion, directory)
          const body = next.skillInvocation
            ? buildSkillInvocationPrompt(next.skillInvocation, next.content)
            : next.content
          const conclusion = await this.run({
            operation,
            member,
            directory,
            readOnly: false,
            history,
            knowledge: discussionKnowledge(this.host.state().knowledge, discussion),
            prompt: `${body}\n\n${context}`,
            messages: discussion.messages,
            purpose: AGENT_RUN_PHASE.discussion,
            parentSignal: undefined,
            recordInput: false,
            parentRunId: undefined,
            inputMessageId: next.id,
          })
          if (!conclusion.trim())
            throw new Error(
              'The Agent returned no final answer. Inspect the recorded execution and existing changes before continuing.',
            )
          if (!isPersonal(project) && projectDirectory(project) === directory)
            await this.services.sources.scan(project)
          discussion.updatedAt = Date.now()
        }
        operation.acceptingInputs = false
      },
      (error) => {
        discussion.error = errorMessage(error)
        const failure = message(member.id, MESSAGE_ROLE.assistant, errorMessage(error))
        failure.status = operation.controller.signal.aborted
          ? MESSAGE_STATUS.interrupted
          : MESSAGE_STATUS.error
        failure.sequence = nextTimelineSequence(discussion.messages, this.host.state().activities)
        discussion.messages.push(failure)
      },
    )
  }

  async compactDiscussion(
    discussion: Discussion,
    memberId?: string,
    focus?: string,
  ): Promise<void> {
    if (discussion.archived) throw new Error('Archived discussions are read-only records.')
    const project = this.host.project(discussion.projectId)
    teamSchema.parse(project.team)
    const member = this.services.teamSettings.member(project, memberId ?? discussion.memberId)
    if (
      [...this.services.operations.values()].some(
        (item) => item.discussionId === discussion.id && !item.controller.signal.aborted,
      )
    )
      throw new Error('Wait for the active response to finish before compacting this discussion.')
    checkDiscussionProvider(
      this.host.state().executions,
      discussion.id,
      member.id,
      effectiveProvider(project.team, member),
    )
    const source = this.services.sources.operationSource(project.id)
    const key = conversationKey(
      project.id,
      discussion.id,
      member.id,
      AGENT_RUN_PHASE.discussion,
      undefined,
      source?.id,
    )
    const history = memberHistory(discussion.messages, member.id, key)
    if (
      !history.some(
        (item) =>
          item.status === MESSAGE_STATUS.complete &&
          item.kind !== MESSAGE_KIND.compaction &&
          item.content.trim().length > 0,
      )
    )
      throw new Error('Send at least one message before compacting this discussion.')
    const operation = this.ownedOperation(
      project.id,
      discussion.id,
      member,
      AGENT_RUN_OWNER.user,
      AGENT_RUN_PHASE.discussion,
    )
    discussion.status = DISCUSSION_STATUS.running
    discussion.error = null
    discussion.updatedAt = Date.now()
    this.launch(
      operation,
      async () => {
        const directory = isPersonal(project)
          ? this.services.toolServices.paths.discussionScratch(project.id, discussion.id)
          : (operation.sourceWorkspace?.path ?? projectDirectory(project))
        if (isPersonal(project)) await mkdir(directory, { recursive: true, mode: 0o700 })
        await this.services.sources.validateSource(operation)
        const summary = await this.run({
          operation,
          member,
          directory,
          readOnly: true,
          compaction: true,
          history,
          knowledge: discussionKnowledge(this.host.state().knowledge, discussion),
          prompt: buildCompactionPrompt(focus),
          messages: discussion.messages,
          purpose: AGENT_RUN_PHASE.discussion,
          parentSignal: undefined,
          recordInput: false,
          parentRunId: undefined,
        })
        if (!summary.trim())
          throw new Error('Compaction returned no summary. Earlier history remains unchanged.')
        discussion.updatedAt = Date.now()
      },
      (error) => {
        discussion.error = errorMessage(error)
      },
    )
  }

  private async run({
    operation,
    member,
    directory,
    readOnly,
    history,
    knowledge,
    prompt,
    messages,
    purpose = AGENT_RUN_PHASE.discussion,
    compaction = false,
    parentSignal,
    recordInput = true,
    parentRunId,
    inputMessageId,
  }: AgentRunRequest): Promise<string> {
    const readsSource = operation.sourceWorkspace?.path === directory
    if (readsSource) {
      operation.sourceReaders++
      this.services.sources.syncSourceMonitor()
    }
    try {
      await this.services.sources.validateSource(operation)
      const workspace = operation.sourceWorkspace
      const project = structuredClone(this.host.project(operation.projectId))
      const currentMember = project.team.members.find((entry) => entry.id === member.id) ?? member
      if (operation.sourceWorkspace) {
        project.workspace = structuredClone(operation.sourceWorkspace)
        project.branch =
          operation.sourceWorkspace.branch ??
          (operation.sourceWorkspace.head ? 'Detached HEAD' : null)
      }
      if (
        workspace &&
        !this.host
          .state()
          .activities.some(
            (activity) =>
              activity.discussionId === operation.discussionId &&
              activity.memberId === member.id &&
              activity.label === 'Working context' &&
              activity.detail.startsWith(`${workspace.id}\n`),
          )
      )
        this.host.activity(
          operation.projectId,
          operation.discussionId,
          null,
          member.id,
          'Working context',
          `${workspace.id}\n${workspaceLabel(workspace)}\nHEAD: ${workspace.head ?? 'none'}`,
        )
      const attachments = operation.attachments ?? []
      const images =
        purpose === AGENT_RUN_PHASE.discussion
          ? (operation.currentImages ?? attachments)
          : attachments
      const attachmentIds = new Set(images.map((attachment) => attachment.id))
      const [inputAttachments, historyAttachments] = await Promise.all([
        this.services.attachmentStore.images(
          toolSessionId(project.id, operation.discussionId),
          images,
        ),
        this.services.attachmentStore.images(
          toolSessionId(project.id, operation.discussionId),
          history
            .flatMap((message) => message.attachments ?? [])
            .filter((attachment) => !attachmentIds.has(attachment.id)),
        ),
      ])
      const result = await new AgentInvocation(
        {
          operation,
          project,
          discussion: this.host.discussion(operation.discussionId),
          activities: this.host.state().activities,
          member: currentMember,
          directory,
          readOnly,
          history,
          knowledge,
          prompt,
          messages,
          executions: this.host.state().executions,
          parentRunId,
          inputMessageId,
          purpose,
          compaction,
          parentSignal,
          recordInput,
          workspace,
          attachments,
          inputAttachments,
          historyAttachments,
        },
        {
          harness: this.services.harness,
          operations: this.services.operations,
          approvals: this.services.approvals,
          coordinatorId: () =>
            this.services.teamSettings.coordinator(this.host.project(operation.projectId)).id,
          checkStopped: (current) => this.checkStopped(current),
          connect: () => this.host.connect(),
          tools: (...args) => this.delegation.tools(...args),
          error: (...args) => this.invocationError(...args),
          changed: (streaming) => this.host.changed(streaming),
          persist: () => this.host.persist(),
          track: (promise) => this.host.track(promise),
          validateSource: (current) => this.services.sources.validateSource(current),
          inspect: async (directory) => (await inspectProject(directory)).codeState,
          observeMcpIssue: (issue) => this.host.observeMcpIssue(issue),
        },
      ).run()
      await this.services.sources.validateSource(operation)
      return result
    } finally {
      if (readsSource) {
        operation.sourceReaders--
        this.services.sources.syncSourceMonitor()
      }
    }
  }

  private invocationError(
    operation: Operation,
    member: TeamMember,
    label: string,
    detail: string,
  ): void {
    this.host.discussion(operation.discussionId).error = detail
    this.host.activity(
      operation.projectId,
      operation.discussionId,
      null,
      member.id,
      label,
      detail,
      ACTIVITY_STATUS.failed,
    )
  }
}
