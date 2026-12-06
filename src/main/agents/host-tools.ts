import { AGENT_RUN_PHASE } from '../../shared/runtime-values'
import { MEMBER_ROLE } from '../../shared/team-values'
import { READ_ONLY_GUIDANCE_TOOLS } from '../approvals/permissions'
import type { HarnessTools } from './interfaces/invocation'
import type { HostToolRun, HostToolCollaborators } from './tools/contracts'
import { createToolGuard } from './tools/guard'
import { createProjectTools } from './tools/project-tools'
import { createDelegationTools } from './tools/delegation-tools'
import { createTeamTools, createEscalationTools } from './tools/team-tools'
import { isPersonal } from '../../shared/personal'

export type { MemberConclusion } from './tools/contracts'

const DELEGATED_PHASES: readonly string[] = [AGENT_RUN_PHASE.delegation, AGENT_RUN_PHASE.meeting]

export function createHostTools(
  run: HostToolRun,
  collaborators: HostToolCollaborators,
): HarnessTools {
  const { context } = run
  if (isPersonal(context.project)) return []
  const guarded = createToolGuard(run, collaborators)
  const tools = createProjectTools(run, collaborators, guarded)
  if (context.coordination)
    return tools.filter((tool) => READ_ONLY_GUIDANCE_TOOLS.includes(tool.name))
  if (
    context.member.role === MEMBER_ROLE.coordinator &&
    context.purpose === AGENT_RUN_PHASE.discussion &&
    !context.coordination
  )
    tools.push(
      ...createDelegationTools(run, collaborators, guarded),
      ...createTeamTools(run, collaborators, guarded),
    )
  else if (context.member.role !== MEMBER_ROLE.coordinator)
    tools.push(...createEscalationTools(run, collaborators, guarded))
  return DELEGATED_PHASES.includes(context.purpose ?? '')
    ? context.purpose === AGENT_RUN_PHASE.meeting
      ? tools.filter((tool) => READ_ONLY_GUIDANCE_TOOLS.includes(tool.name))
      : tools
    : tools
}
