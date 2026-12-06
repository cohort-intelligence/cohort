import { LoaderCircle } from 'lucide-react'
import type { AgentRun, Approval, Discussion, TeamMember } from '../../shared/contracts'
import { AGENT_RUN_OWNER } from '../../shared/runtime-values'
import { approvalsForRun, approvalWaitingLabel, runPhaseLabel } from './runtime-feedback'

interface Props {
  run: AgentRun
  member: TeamMember
  discussion: Discussion | undefined
  open(): void
  approvals?: Approval[]
}

export function AgentRunActivity({ run, member, discussion, open, approvals = [] }: Props) {
  const waiting = approvalWaitingLabel(approvalsForRun(run, approvals))
  return (
    <li className="runtime-run">
      <div className="runtime-run-heading">
        <LoaderCircle className="activity-spinner" size={14} aria-hidden="true" />
        <span>{member.name} is busy</span>
        <span>{runPhaseLabel(run.phase)}</span>
        {waiting && <span className="runtime-work-waiting">{waiting}</span>}
        <button className="text-link" onClick={open}>
          {'View running discussion'}
        </button>
      </div>
      <div className="runtime-run-context">
        <span>
          {run.owner === AGENT_RUN_OWNER.user ? 'Your invocation' : 'Coordinator invocation'}
          {' / '}
          {discussion?.title ?? 'Unavailable discussion'}
        </span>
      </div>
    </li>
  )
}
