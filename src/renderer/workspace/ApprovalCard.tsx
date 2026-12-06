import { useId } from 'react'
import { ChevronRight, CircleHelp, ShieldCheck } from 'lucide-react'
import type { Approval, Discussion, Project } from '../../shared/contracts'
import { APPROVAL_KIND } from '../../shared/runtime-values'
import { isPersonal } from '../../shared/personal'
import { workspaceLabel } from '../../shared/project-workspace'
import { toolGrantScopeSchema, type ToolGrantScope } from '../../shared/tool-settings'

interface Props {
  approval: Approval
  project: Project | undefined
  discussion: Discussion | undefined
  answer: string
  expanded: boolean
  pending: boolean
  scope: ToolGrantScope
  changeAnswer(answer: string): void
  changeScope(scope: ToolGrantScope): void
  changeExpanded(expanded: boolean): void
  openDiscussion(): void
  respond(approved: boolean, scope?: ToolGrantScope): void
}

export function ApprovalCard({
  approval,
  project,
  discussion,
  answer,
  expanded,
  pending,
  scope,
  changeAnswer,
  changeScope,
  changeExpanded,
  openDiscussion,
  respond,
}: Props) {
  const titleId = useId()
  const personal = isPersonal(project)
  const member = project?.team.members.find((item) => item.id === approval.memberId)
  const question = approval.kind === APPROVAL_KIND.question
  const tool = !question ? approval.tool : undefined
  const allowLabel =
    scope === 'project'
      ? personal
        ? 'Always allow in Instant'
        : 'Always allow in this project'
      : scope === 'discussion'
        ? 'Allow in this discussion'
        : 'Allow once'
  const StatusIcon = question ? CircleHelp : ShieldCheck
  return (
    <article className="approval-card" aria-labelledby={titleId} data-approval-id={approval.id}>
      <header className="approval-card-heading">
        <span className="approval-card-mark" aria-hidden="true">
          <StatusIcon size={15} />
        </span>
        <div className="approval-card-title">
          <h3 id={titleId}>{approval.title}</h3>
          <p className="approval-origin">
            {project?.name ?? approval.projectId} / {member?.name ?? approval.memberId}
            {' / '}
            <button className="text-link" onClick={openDiscussion}>
              {discussion?.title ?? 'Discussion'}
            </button>
          </p>
        </div>
      </header>
      <details
        className="approval-request"
        open={expanded}
        onToggle={(event) => {
          if (event.currentTarget.open !== expanded) changeExpanded(event.currentTarget.open)
        }}
      >
        <summary>
          <ChevronRight className="timeline-chevron" size={13} aria-hidden="true" />
          Request details
        </summary>
        <div className="approval-detail-body">
          <pre>{approval.detail}</pre>
          {tool && (
            <p className="approval-scope-help">
              Tool: <code>{tool.toolId}</code>
            </p>
          )}
          {approval.workspace && (
            <p className="mono workspace-path">
              Execution workspace: {workspaceLabel(approval.workspace)}
            </p>
          )}
        </div>
      </details>
      <div className="approval-response">
        {approval.choices.length > 0 && (
          <select
            aria-label={`Answer ${approval.title}`}
            value={answer}
            disabled={pending}
            onChange={(event) => changeAnswer(event.target.value)}
          >
            <option value="">Choose an answer</option>
            {approval.choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        )}
        {approval.allowFreeform && (
          <input
            aria-label={`Freeform answer ${approval.title}`}
            placeholder="Your answer..."
            value={answer}
            disabled={pending}
            onChange={(event) => changeAnswer(event.target.value)}
          />
        )}
        {tool && (
          <select
            aria-label="Tool approval scope"
            value={scope}
            disabled={pending}
            onChange={(event) => changeScope(toolGrantScopeSchema.parse(event.target.value))}
          >
            {tool.scopes.includes('once') && <option value="once">This call only</option>}
            {tool.scopes.includes('discussion') && (
              <option value="discussion">This tool / this discussion</option>
            )}
            {tool.scopes.includes('project') && (
              <option value="project">
                {personal ? 'This tool / always in Instant' : 'This tool / always in this project'}
              </option>
            )}
          </select>
        )}
        {tool && scope !== 'once' && (
          <p className="approval-scope-help">
            Applies to any arguments in{' '}
            {scope === 'project' && personal ? 'Instant' : `this ${scope}`}.
          </p>
        )}
        <div className="actions">
          <button disabled={pending} onClick={() => respond(false)}>
            Deny
          </button>
          <button
            className="primary"
            disabled={pending || (question && !answer.trim())}
            onClick={() => respond(true, tool ? scope : undefined)}
          >
            {pending
              ? 'Responding...'
              : question
                ? 'Answer'
                : tool
                  ? allowLabel
                  : (approval.approveLabel ?? 'Allow once')}
          </button>
        </div>
      </div>
    </article>
  )
}
