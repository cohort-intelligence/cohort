import { defineAgentTool as defineTool } from '../runtime/define-tool'
import type { HarnessTools } from '../interfaces/invocation'
import type { HostToolRun, HostToolCollaborators } from './contracts'
import type { ToolGuard } from './guard'
import { HOST_TOOL } from '../../../shared/host-tool-names'
import { AGENT_RUN_OWNER, AGENT_RUN_PHASE } from '../../../shared/runtime-values'
import { InterruptedRun } from '../runtime/errors'
import { callParameters, meetingParameters } from './parameters'

const MAX_COORDINATOR_MEETINGS = 8

export function createDelegationTools(
  run: HostToolRun,
  collaborators: HostToolCollaborators,
  guarded: ToolGuard,
): HarnessTools {
  const { operation, runId, context, signal } = run
  return [
    defineTool(HOST_TOOL.callAgent, {
      description:
        'Delegate concrete work or focused review to an available teammate in the current workspace. Set readOnly for advice/review. Await the result, then continue coordinating; tool permissions remain unchanged.',
      parameters: callParameters,
      handler: (args) =>
        guarded('Call Agent', async () => {
          const { memberId, instruction, readOnly } = callParameters.parse(args)
          const member = collaborators.dispatchTargets(operation, context.member, [memberId])[0]!
          collaborators.reserveAgent(
            operation,
            member,
            AGENT_RUN_OWNER.coordinator,
            AGENT_RUN_PHASE.delegation,
          )
          try {
            return await collaborators.callMember(
              operation,
              member,
              instruction,
              AGENT_RUN_PHASE.delegation,
              signal,
              runId,
              readOnly,
            )
          } finally {
            collaborators.releaseAgent(operation, member.id)
          }
        }),
    }),
    defineTool(HOST_TOOL.teamMeeting, {
      description:
        'Discuss an approach or disagreement with available teammates. Each speaker sees the discussion and earlier conclusions from this round. Repeat with a focused agenda when needed, then delegate actual work.',
      parameters: meetingParameters,
      handler: (args) =>
        guarded('Team meeting', async () => {
          const { memberIds, agenda } = meetingParameters.parse(args)
          if (operation.meetings >= MAX_COORDINATOR_MEETINGS)
            throw new Error(
              'This Coordinator turn exhausted its eight discussion rounds. Summarize progress and remaining blockers.',
            )
          const members = collaborators.dispatchTargets(operation, context.member, memberIds)
          operation.meetings++
          for (const member of members)
            collaborators.reserveAgent(
              operation,
              member,
              AGENT_RUN_OWNER.coordinator,
              AGENT_RUN_PHASE.meeting,
            )
          try {
            const conclusions: import('./contracts').MemberConclusion[] = []
            for (const member of members) {
              if (signal.aborted) throw new InterruptedRun()
              conclusions.push(
                await collaborators.callMember(
                  operation,
                  member,
                  `Team discussion: one focused contribution; do not edit or recursively call teammates.\nAgenda: ${agenda}\n` +
                    `Participants: ${members.map((member) => `${member.name} (${member.id})`).join(', ')}\n` +
                    `Earlier contributions this round:\n${conclusions.map((item) => `${item.memberId}: ${item.conclusion}`).join('\n') || '(You are the first speaker.)'}\n` +
                    'Build on the earlier contributions. Report concrete proposals, disagreements, evidence and suggested ownership.',
                  AGENT_RUN_PHASE.meeting,
                  signal,
                  runId,
                  true,
                ),
              )
            }
            collaborators.activity(
              operation.projectId,
              operation.discussionId,
              runId,
              context.member.id,
              'Bounded team meeting conclusions',
              JSON.stringify({ agenda, conclusions }),
            )
            return {
              agenda,
              rounds: 1,
              conclusions,
              purpose: 'Discussion only; delegate execution with call_agent.',
            }
          } finally {
            for (const member of members) collaborators.releaseAgent(operation, member.id)
          }
        }),
    }),
  ]
}
