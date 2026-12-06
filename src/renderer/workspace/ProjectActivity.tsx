import { ChevronRight } from 'lucide-react'
import type { AgentRun, Approval, Discussion, Project } from '../../shared/contracts'
import { AgentRunActivity } from './AgentRunActivity'
import { projectActivity } from './runtime-feedback'
import './runtime-feedback.css'

interface Props {
  project: Project
  runs: AgentRun[]
  approvals: Approval[]
  discussions: Discussion[]
  open(origin: Pick<AgentRun, 'projectId' | 'discussionId' | 'memberId' | 'runId'>): void
}

export function ProjectActivity({ project, runs, approvals, discussions, open }: Props) {
  const activity = projectActivity(project.id, runs, approvals)
  if (!activity.runs.length && !activity.approvals.length) return null

  const row = (run: AgentRun) => {
    const member = project.team.members.find((member) => member.id === run.memberId) ?? {
      id: run.memberId,
      name: 'Unavailable Agent',
      role: 'specialist' as const,
      prompt: '',
      model: null,
      plugins: [],
    }
    return (
      <AgentRunActivity
        key={JSON.stringify([run.memberId, run.discussionId, run.runId, run.startedAt])}
        run={run}
        member={member}
        discussion={discussions.find(
          (discussion) => discussion.projectId === project.id && discussion.id === run.discussionId,
        )}
        approvals={activity.approvals}
        open={() => open(run)}
      />
    )
  }
  return (
    <section className="project-activity" aria-label="Project activity">
      <details className="project-activity-details" open>
        <summary>
          <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
          <span className="project-activity-summary" role="status" aria-atomic="true">
            {activity.runs.length} active {activity.runs.length === 1 ? 'Agent' : 'Agents'}
            {activity.waitingCount > 0 &&
              ` · ${activity.waitingCount} pending ${activity.waitingCount === 1 ? 'request' : 'requests'} awaiting your response`}
          </span>
        </summary>
        <ul className="project-activity-rows" role="list">
          {activity.runs.map(row)}
          {activity.orphanApprovals.map((approval) => (
            <li className="runtime-orphan-approval" key={approval.id}>
              <div>
                <span>{approval.title}</span>
                <span>
                  {approval.kind === 'permission' ? 'Awaiting permission' : 'Awaiting your answer'}
                  {' · No matching active invocation'}
                </span>
              </div>
              <button className="text-link" onClick={() => open(approval)}>
                View pending request
              </button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
