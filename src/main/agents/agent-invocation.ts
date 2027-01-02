import {
  message,
  conversationKey,
  messagePrefix,
  identityHash,
  checkDiscussionProvider,
} from './invocation-history'
import { randomUUID } from 'node:crypto'
import {
  errorMessage,
  MAX_TEAM_MEMBERS,
  type AgentRun,
  type CodeState,
  type Discussion,
  type Execution,
  type ExecutionUsage,
  type Message,
  type PersistentState,
  type Project,
  type SharedKnowledge,
  type SourceWorkspace,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { nextTimelineSequence } from '../../shared/conversation-timeline'
import { MESSAGE_KIND, MESSAGE_ROLE, MESSAGE_STATUS } from '../../shared/conversation-values'
import {
  ACTIVITY_STATUS,
  AGENT_RUN_OWNER,
  AGENT_RUN_PHASE,
  CONNECTION_STATUS,
} from '../../shared/runtime-values'
import type { ApprovalBroker } from '../approvals/approval-broker'
import type { Harness, HarnessEvent, HarnessTools, RunContext } from './interfaces/invocation'
import { InterruptedRun } from './runtime/errors'
import { completedText } from './runtime/result'
import type { Operation, OperationRegistry } from './operations'
import type { Attachment } from '../../shared/attachments'
import { toolSessionId } from '../storage/paths'
import { effectiveProvider } from '../../shared/agent-settings'
import { MODEL_PROVIDER } from '../../shared/model-provider'
import { EXECUTION_STATUS } from '../../shared/execution-values'
import { isPersonal } from '../../shared/personal'
import type { McpIssue } from '../../shared/conversation-plugins'
import { HOST_TOOL } from '../../shared/host-tool-names'
import { addUsage } from '../../shared/usage'

const UNIQUE_INVOCATION_PHASES: readonly AgentRun['phase'][] = [
  AGENT_RUN_PHASE.recovery,
  AGENT_RUN_PHASE.meeting,
]
const CHILD_INVOCATION_PHASES: readonly AgentRun['phase'][] = [
  AGENT_RUN_PHASE.delegation,
  AGENT_RUN_PHASE.meeting,
  AGENT_RUN_PHASE.recovery,
]

interface InvocationRequest {
  operation: Operation
  project: Project
  discussion: Discussion
  activities: PersistentState['activities']
  member: TeamMember
  directory: string
  readOnly: boolean
  history: Message[]
  knowledge: SharedKnowledge[]
  prompt: string
  messages: Message[]
  executions: Execution[]
  parentRunId?: string
  inputMessageId?: string
  purpose: AgentRun['phase']
  compaction?: boolean
  parentSignal?: AbortSignal
  recordInput: boolean
  workspace?: SourceWorkspace
  attachments?: Attachment[]
  inputAttachments?: RunContext['attachments']
  historyAttachments?: RunContext['historyAttachments']
}

interface InvocationCollaborators {
  harness: Harness
  operations: OperationRegistry
  approvals: ApprovalBroker
  coordinatorId(): string
  checkStopped(operation: Operation): void
  connect(): Promise<WorkspaceSnapshot>
  tools(operation: Operation, runId: string, context: RunContext, signal: AbortSignal): HarnessTools
  error(operation: Operation, member: TeamMember, label: string, detail: string): void
  changed(streaming?: boolean): void
  persist(): Promise<void>
  track<T>(promise: Promise<T>): Promise<T>
  validateSource?(operation: Operation): Promise<void>
  inspect(directory: string): Promise<CodeState>
  observeMcpIssue?(issue: McpIssue): void
}

export class AgentInvocation {
  private readonly runId = randomUUID()
  private readonly controller = new AbortController()
  private readonly messageIds = new Set<string>()
  private runError: string | null = null
  private usage: ExecutionUsage | undefined

  constructor(
    private readonly request: InvocationRequest,
    private readonly collaborators: InvocationCollaborators,
  ) {}

  async run(): Promise<string> {
    const { operation, parentSignal, member, purpose, readOnly, directory } = this.request
    const signal = AbortSignal.any([
      operation.controller.signal,
      this.controller.signal,
      ...(parentSignal ? [parentSignal] : []),
    ])
    const work = () => this.execute(signal)
    if (
      !readOnly &&
      (purpose === AGENT_RUN_PHASE.delegation || member.id !== this.collaborators.coordinatorId())
    )
      return this.collaborators.operations.withWorkspace(directory, this.runId, signal, work)
    return work()
  }

  private async execute(signal: AbortSignal): Promise<string> {
    const { operation, member, purpose, messages } = this.request
    const { harness, operations, approvals } = this.collaborators
    const provider = effectiveProvider(this.request.project.team, member)
    const alreadyBound = checkDiscussionProvider(
      this.request.executions,
      operation.discussionId,
      member.id,
      provider,
    )
    const key = conversationKey(
      operation.projectId,
      operation.discussionId,
      member.id,
      purpose,
      UNIQUE_INVOCATION_PHASES.includes(purpose) ? this.runId : undefined,
    )
    const lease = operations.beginRun(operation, member, this.runId, purpose)
    lease.workspace = this.request.workspace && structuredClone(this.request.workspace)
    const execution: Execution = {
      id: this.runId,
      operationId: operation.id,
      projectId: operation.projectId,
      discussionId: operation.discussionId,
      parentRunId: this.request.parentRunId ?? null,
      memberId: member.id,
      owner: lease.owner,
      phase: purpose,
      readOnly: this.request.readOnly,
      workspace: this.request.workspace && structuredClone(this.request.workspace),
      status: EXECUTION_STATUS.running,
      startedAt: Date.now(),
      completedAt: null,
      inputMessageId: this.request.inputMessageId ?? null,
      messageIds: [],
      codeStateBefore: null,
      codeStateAfter: null,
      error: null,
    }
    this.request.executions.push(execution)
    const existingInput = messages.find((item) => item.id === execution.inputMessageId)
    if (existingInput) existingInput.runId = this.runId
    operation.keys.add(key)
    if (!CHILD_INVOCATION_PHASES.includes(purpose)) operation.memberId = member.id
    const abort = () => {
      approvals.release(operation.id, this.runId)
      const stopped = this.collaborators.track(
        harness.abort(key).catch((error: unknown) => {
          this.collaborators.error(
            operation,
            member,
            'Stop failed',
            `Unable to stop Agent runtime: ${errorMessage(error)}`,
          )
        }),
      )
      const tracked = stopped.finally(() => {
        operation.aborts.delete(tracked)
      })
      operation.aborts.set(tracked, this.runId)
    }
    signal.addEventListener('abort', abort, { once: true })
    let acceptingOutput = true
    try {
      const context = this.context(key, lease.owner)
      this.checkStopped(signal)
      if (this.request.recordInput) {
        const input = message(
          context.senderId ?? null,
          MESSAGE_ROLE.user,
          this.request.prompt,
          member.id,
          context.inputSource,
        )
        input.id = `${messagePrefix(key)}:input:${input.id}`
        input.runId = this.runId
        execution.inputMessageId = input.id
        if (this.request.attachments?.length) input.attachments = this.request.attachments
        input.sequence = nextTimelineSequence(
          messages,
          this.request.activities,
          this.request.discussion.messages,
        )
        messages.push(input)
        operations.observeActivity(operation.id, member.id, this.runId)
        await this.collaborators.persist()
      }
      this.checkStopped(signal)
      if (provider.type === MODEL_PROVIDER.copilot) {
        const connection = await this.collaborators.connect()
        this.checkStopped(signal)
        if (
          connection.connection.status !== CONNECTION_STATUS.ready ||
          !connection.connection.authenticated
        ) {
          throw new Error(connection.connection.error ?? 'The Agent runtime is not authenticated.')
        }
      }
      const withWorkspace = <T>(work: () => Promise<T>) =>
        operations.withWorkspace(this.request.directory, this.runId, signal, work)
      this.checkStopped(signal)
      if (!isPersonal(this.request.project) && !this.request.compaction)
        execution.codeStateBefore = await this.collaborators.inspect(this.request.directory)
      execution.provider = provider
      // Persist the first destination before sending any conversation content.
      if (!alreadyBound) await this.collaborators.persist()
      this.checkStopped(signal)
      await harness.run(
        context,
        this.request.prompt + this.startup(context),
        this.collaborators.tools(operation, this.runId, context, signal),
        {
          signal,
          event: (event) => {
            if (signal.aborted || !operations.has(operation.id)) return
            if (!operations.observeActivity(operation.id, member.id, this.runId)) return
            this.event(event, key)
          },
          bufferedOutput: (events) => {
            if (!acceptingOutput || !operations.has(operation.id)) return
            for (const event of events) this.event(event, key)
          },
          ask: (prompt) =>
            signal.aborted
              ? Promise.resolve({ approved: false, answer: 'The run has ended.' })
              : approvals.ask(
                  operation,
                  this.runId,
                  member.id,
                  prompt,
                  undefined,
                  this.request.workspace,
                ),
          validateContext: () =>
            this.collaborators.validateSource?.(operation) ?? Promise.resolve(),
          releaseApprovals: () => approvals.release(operation.id, this.runId),
          withWorkspace,
        },
      )
      this.checkStopped(signal)
      if (this.runError) throw new Error(this.runError)
      const output = messages.filter((item) => this.messageIds.has(item.id))
      for (const item of output) item.status = MESSAGE_STATUS.complete
      execution.status = EXECUTION_STATUS.complete
      return output
        .filter((item) => item.kind !== MESSAGE_KIND.reasoning)
        .map((item) => item.content)
        .join('\n\n')
    } catch (error) {
      execution.status = signal.aborted ? EXECUTION_STATUS.interrupted : EXECUTION_STATUS.failed
      execution.error = errorMessage(error)
      for (const item of messages) {
        if (this.messageIds.has(item.id) && item.status === MESSAGE_STATUS.streaming) {
          item.status = operation.controller.signal.aborted
            ? MESSAGE_STATUS.interrupted
            : MESSAGE_STATUS.error
        }
      }
      throw error
    } finally {
      execution.messageIds = [...this.messageIds]
      acceptingOutput = false
      signal.removeEventListener('abort', abort)
      this.controller.abort()
      operation.keys.delete(key)
      approvals.release(operation.id, this.runId)
      await Promise.allSettled(
        [...operation.children]
          .filter(([, owner]) => owner === this.runId)
          .map(([promise]) => promise),
      )
      await Promise.allSettled(
        [...operation.aborts]
          .filter(([, owner]) => owner === this.runId)
          .map(([promise]) => promise),
      )
      let evidenceError: Error | undefined
      if (execution.codeStateBefore) {
        try {
          execution.codeStateAfter = await this.collaborators.inspect(this.request.directory)
        } catch (error) {
          execution.status = EXECUTION_STATUS.failed
          execution.error = `Unable to capture the resulting code state: ${errorMessage(error)}`
          evidenceError = new Error(execution.error, { cause: error })
          this.collaborators.error(operation, member, 'Execution evidence failed', execution.error)
        }
      }
      operations.releaseAgent(operation, member.id, this.runId)
      const prefix = `${operation.discussionId}:${this.runId}:`
      for (const activity of this.request.activities) {
        if (activity.id.startsWith(prefix) && activity.status === ACTIVITY_STATUS.running) {
          activity.status = ACTIVITY_STATUS.failed
          activity.completedAt = Date.now()
          const reason = 'The run ended before this activity completed.'
          activity.detail = activity.detail ? `${activity.detail}\n${reason}` : reason
        }
      }
      if (this.usage) execution.usage = this.usage
      execution.completedAt = Date.now()
      await this.collaborators.persist()
      if (evidenceError) throw evidenceError
    }
  }

  private checkStopped(signal: AbortSignal): void {
    this.collaborators.checkStopped(this.request.operation)
    if (signal.aborted) throw new InterruptedRun()
  }

  private context(key: string, owner: AgentRun['owner']): RunContext {
    const { project, member, directory, readOnly, history, knowledge, purpose } = this.request
    return {
      key,
      runId: this.runId,
      sessionId: toolSessionId(project.id, this.request.discussion.id),
      project: structuredClone(project),
      member: structuredClone(member),
      directory,
      workspace: this.request.workspace && structuredClone(this.request.workspace),
      readOnly,
      history: structuredClone(history),
      knowledge: structuredClone(knowledge),
      purpose,
      attachments: this.request.inputAttachments,
      historyAttachments: this.request.historyAttachments,
      inputSource: owner,
      ...(owner === AGENT_RUN_OWNER.coordinator
        ? { senderId: this.collaborators.coordinatorId() }
        : {}),
      ...(purpose === AGENT_RUN_PHASE.recovery ? { coordination: true } : {}),
      ...(this.request.compaction ? { compaction: true } : {}),
    }
  }

  private startup(context: RunContext): string {
    if (this.request.compaction || isPersonal(context.project)) return ''
    const { member, purpose, discussion } = this.request
    return member.id === context.project.team.coordinatorId &&
      purpose === AGENT_RUN_PHASE.discussion
      ? `\n\nCoordinator startup context:\nDiscussion title: ${discussion.title}\nTitle source: ${discussion.titleSource}\n` +
          `Current Team members:\n${JSON.stringify(
            context.project.team.members.map(({ id, name }) => ({ id, name })),
          )}\n` +
          'Name pending discussions with name_discussion. Read current members, available connected Providers/model catalogues and Skill/MCP IDs with list_agent_capabilities. ' +
          'Reuse existing teammates first. Search list_agent_capabilities for Agent Library templates. Use add_agent_from_library with templateId and revision for existing templates. If none fit, use create_agent for project-only teammates. Neither writes to the library. Only if the user asks to save a teammate, call propose_agent_template with its memberId to offer an editable preview; the user must save it. Use update_agent to change a requested idle teammate and remove_agent to remove requested idle teammates. ' +
          'When asked to import Skills or connect HTTPS MCP services, use propose_plugin_setup. Group a Skill collection by source and multiple services by target, using separate Skill and MCP cards. It only creates a review card; never say resources were added or ask for a secret in chat. ' +
          'These tools add one Agent or a batch of Agents (pass agents together when creating multiple teammates so setup is confirmed once), not a complete Team replacement. Use returned Provider references and catalogue model IDs; assigning a Provider or capabilities beyond the Coordinator asks the user and does not grant Tool execution permissions. Report readiness separately from saved configuration. ' +
          `Use call_agent for execution or focused review and team_meeting for discussion. Continue after their results and give the user a final outcome grounded in evidence. The current Team limit is ${MAX_TEAM_MEMBERS} Agents including you. Do not fill all slots automatically.`
      : ''
  }

  private event(event: HarnessEvent, key: string): void {
    if (event.type === 'runtime_activity') return
    if (event.type === 'usage') {
      // Saved with the execution record when the run ends; not worth its own snapshot.
      this.usage = addUsage(this.usage, event.usage)
      return
    }
    const { operation, member, activities, messages } = this.request
    if (event.type === 'error') {
      this.runError = event.message
      this.collaborators.error(operation, member, 'Agent error', event.message)
      return
    }
    const reasoning = event.type === 'reasoning_delta' || event.type === 'reasoning'
    const id = `${event.type === 'activity' ? operation.discussionId : messagePrefix(key)}:${this.runId}:${reasoning ? 'reasoning:' : ''}${identityHash(event.id)}`
    if (event.type === 'activity') {
      const issue = event.mcpIssue
      if (issue) this.collaborators.observeMcpIssue?.(issue)
      const repeated =
        issue &&
        activities.some(
          (activity) =>
            activity.id !== id &&
            activity.discussionId === operation.discussionId &&
            activity.memberId === member.id &&
            activity.mcpIssue?.pluginId === issue.pluginId &&
            activity.mcpIssue.binding === issue.binding &&
            activity.mcpIssue.kind === issue.kind &&
            activity.mcpIssue.tool?.id === issue.tool?.id &&
            !activity.mcpIssue.removed &&
            !activity.mcpIssue.check?.ready,
        )
      const toolDetails = {
        ...(event.toolArguments !== undefined || event.toolResult !== undefined
          ? { kind: 'tool' as const }
          : {}),
        ...(event.toolArguments !== undefined
          ? {
              toolArguments: [
                HOST_TOOL.proposePluginSetup,
                `app/${HOST_TOOL.proposePluginSetup}`,
              ].includes(event.label)
                ? '(Review in the setup card.)'
                : event.toolArguments,
            }
          : {}),
        ...(event.toolResult !== undefined ? { toolResult: event.toolResult } : {}),
        ...(event.toolAuthorization ? { toolAuthorization: event.toolAuthorization } : {}),
        ...(issue && !repeated ? { mcpIssue: issue } : {}),
      }
      const existing = activities.find((activity) => activity.id === id)
      if (existing) {
        if (event.label) existing.label = event.label
        if (event.detail) existing.detail = event.detail
        Object.assign(existing, toolDetails)
        existing.status = event.status
        existing.completedAt = event.status === ACTIVITY_STATUS.running ? undefined : Date.now()
      } else {
        activities.push({
          id,
          projectId: operation.projectId,
          discussionId: operation.discussionId,
          runId: this.runId,
          memberId: member.id,
          label: event.label,
          detail: event.detail,
          ...toolDetails,
          status: event.status,
          createdAt: Date.now(),
          ...(event.status !== ACTIVITY_STATUS.running ? { completedAt: Date.now() } : {}),
          sequence: nextTimelineSequence(messages, activities, this.request.discussion.messages),
        })
      }
    } else {
      let item = messages.find((item) => item.id === id)
      if (!item) {
        item = {
          ...message(member.id, MESSAGE_ROLE.assistant, '', member.id),
          runId: this.runId,
          id,
          ...(reasoning
            ? { kind: MESSAGE_KIND.reasoning }
            : this.request.compaction
              ? { kind: MESSAGE_KIND.compaction }
              : {}),
          sequence: nextTimelineSequence(messages, activities, this.request.discussion.messages),
          status: MESSAGE_STATUS.streaming,
        }
        messages.push(item)
      }
      this.messageIds.add(item.id)
      if (event.type === 'delta' || event.type === 'reasoning_delta') item.content += event.content
      else {
        item.content = completedText(event, item.content)
        item.status = MESSAGE_STATUS.complete
      }
    }
    this.collaborators.changed(event.type === 'delta' || event.type === 'reasoning_delta')
  }
}
