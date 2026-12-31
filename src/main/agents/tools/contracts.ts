import type {
  Activity,
  AgentRun,
  CheckRecord,
  Discussion,
  Project,
  TeamMember,
} from '../../../shared/contracts'
import type {
  AgentCapabilityCatalogue,
  AgentCapabilityQuery,
  AgentConfigurationResult,
  AgentRemovalResult,
  AddLibraryAgentInput,
  CreateAgentInput,
  UpdateAgentInput,
} from '../../../shared/agent-setup'
import type { RunContext } from '../interfaces/invocation'
import type { Operation } from '../operations'
import type { PluginProposal } from '../../../shared/conversation-plugins'

export interface MemberConclusion {
  memberId: string
  conclusion: string
  evidenceIds: string[]
  blocker?: string
}

export interface HostToolScope {
  operation: Operation
  runId: string
  signal: AbortSignal
}

export interface HostToolRun extends HostToolScope {
  context: RunContext
}

export interface HostToolCollaborators {
  checkStopped(operation: Operation): void
  activity(
    projectId: string,
    discussionId: string,
    runId: string | null,
    memberId: string,
    label: string,
    detail: string,
    status?: 'complete' | 'failed' | 'denied',
    metadata?: Pick<Activity, 'agentCreation' | 'agentUpdate' | 'templateMemberId'>,
  ): void
  persist(): Promise<void>
  project(projectId: string): Project
  discussion(discussionId: string): Discussion
  runCheck(
    operation: Operation,
    runId: string,
    member: TeamMember,
    name: string,
    signal: AbortSignal,
  ): Promise<CheckRecord>
  dispatchTargets(operation: Operation, caller: TeamMember, memberIds: string[]): TeamMember[]
  reserveAgent(
    operation: Operation,
    member: TeamMember,
    owner: AgentRun['owner'],
    phase: AgentRun['phase'],
  ): void
  releaseAgent(operation: Operation, memberId: string): void
  callMember(
    operation: Operation,
    member: TeamMember,
    instruction: string,
    phase: 'delegation' | 'meeting',
    signal: AbortSignal,
    parentRunId: string,
    readOnly: boolean,
  ): Promise<MemberConclusion>
  listAgentCapabilities(
    scope: HostToolScope,
    query: AgentCapabilityQuery,
  ): Promise<AgentCapabilityCatalogue>
  addAgents(
    scope: HostToolScope,
    inputs: (AddLibraryAgentInput | CreateAgentInput)[],
    reason: string,
  ): Promise<AgentConfigurationResult[]>
  updateAgent(
    scope: HostToolScope,
    memberId: string,
    changes: UpdateAgentInput,
    reason: string,
  ): Promise<AgentConfigurationResult>
  removeAgents(
    scope: HostToolScope,
    memberIds: string[],
    reason: string,
  ): Promise<AgentRemovalResult>
  proposePluginSetup?(scope: HostToolScope, proposal: PluginProposal): Promise<{ draftId: string }>
  isPeerBusy(memberId: string): boolean
  askPeer(
    run: HostToolRun,
    memberId: string,
    question: string,
  ): Promise<
    | { status: 'busy'; memberId: string }
    | { status: 'answered'; memberId: string; guidance: string }
  >
  coordinate(operation: Operation, member: TeamMember, report: string): Promise<string>
  validateSource?(): Promise<void>
}
