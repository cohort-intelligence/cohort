import { useId, useRef, type KeyboardEvent } from 'react'
import { ChevronRight, CircleHelp, ShieldCheck } from 'lucide-react'
import type { Approval, Discussion, Project } from '../../shared/contracts'
import { APPROVAL_KIND } from '../../shared/runtime-values'
import { isPersonal } from '../../shared/personal'
import { workspaceLabel } from '../../shared/project-workspace'
import { toolGrantScopeSchema, type ToolGrantScope } from '../../shared/tool-settings'
import {
  hasApprovalDetails,
  resolveApprovalAnswer,
  selectApprovalChoice,
  selectApprovalCustom,
  updateApprovalCustomText,
  type ApprovalDraft,
} from './approval-queue'

interface Props {
  approval: Approval
  project: Project | undefined
  discussion: Discussion | undefined
  draft: ApprovalDraft
  expanded: boolean
  pending: boolean
  scope: ToolGrantScope
  changeDraft(draft: ApprovalDraft): void
  changeScope(scope: ToolGrantScope): void
  changeExpanded(expanded: boolean): void
  openDiscussion(): void
  respond(approved: boolean, scope?: ToolGrantScope): void
}

export function ApprovalCard({
  approval,
  project,
  discussion,
  draft,
  expanded,
  pending,
  scope,
  changeDraft,
  changeScope,
  changeExpanded,
  openDiscussion,
  respond,
}: Props) {
  const titleId = useId()
  const groupId = useId()
  const customInputRef = useRef<HTMLInputElement>(null)
  const personal = isPersonal(project)
  const member = project?.team.members.find((item) => item.id === approval.memberId)
  const question = approval.kind === APPROVAL_KIND.question
  const tool = !question ? approval.tool : undefined
  const hasChoices = approval.choices.length > 0
  const hasDetails = hasApprovalDetails(approval)
  const hasBody = hasDetails || hasChoices || approval.allowFreeform
  const customChecked = hasChoices && approval.allowFreeform && draft.mode === 'custom'
  const resolvedAnswer = resolveApprovalAnswer(approval, draft)
  const canSubmit = !pending && (!question || Boolean(resolvedAnswer.trim()))
  const allowLabel =
    scope === 'project'
      ? personal
        ? 'Always allow in Instant'
        : 'Always allow in this project'
      : scope === 'discussion'
        ? 'Allow in this discussion'
        : 'Allow once'
  const StatusIcon = question ? CircleHelp : ShieldCheck

  const handleFreeformKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (pending || (hasChoices && !customChecked) || !draft.customText.trim()) return
    respond(true)
  }

  return (
    <article
      className={`approval-card${question ? ' approval-card-question' : ''}`}
      aria-labelledby={titleId}
      data-approval-id={approval.id}
    >
      <header className="approval-card-heading">
        <span className="approval-card-mark" aria-hidden="true">
          <StatusIcon size={15} />
        </span>
        <div className="approval-card-title">
          <h3 id={titleId}>{approval.title}</h3>
          <p className="approval-origin">
            {project?.name ?? approval.projectId} / {member?.name ?? approval.memberId}
            {' / '}
            <button type="button" className="text-link" onClick={openDiscussion}>
              {discussion?.title ?? 'Discussion'}
            </button>
          </p>
        </div>
      </header>
      {hasBody && (
        <div className="approval-card-body">
          <div className="approval-card-body-inner">
            {hasDetails && (
              <details
                className="approval-request"
                open={expanded}
                onToggle={(event) => {
                  if (event.currentTarget.open !== expanded)
                    changeExpanded(event.currentTarget.open)
                }}
              >
                <summary>
                  <ChevronRight className="timeline-chevron" size={13} aria-hidden="true" />
                  Request details
                </summary>
                <div className="approval-detail-body">
                  {approval.detail.trim() && <pre>{approval.detail}</pre>}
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
            )}
            {hasChoices && (
              <fieldset className="approval-choices" disabled={pending}>
                <legend className="sr-only">{`Answer ${approval.title}`}</legend>
                {approval.choices.map((choice, index) => {
                  const choiceId = `${groupId}-choice-${index}`
                  const checked = draft.mode === 'choice' && draft.choiceIndex === index
                  return (
                    <label
                      key={`${index}-${choice}`}
                      className={`approval-choice${checked ? ' selected' : ''}`}
                      htmlFor={choiceId}
                    >
                      <input
                        id={choiceId}
                        type="radio"
                        name={groupId}
                        value={String(index)}
                        checked={checked}
                        onChange={() => changeDraft(selectApprovalChoice(draft, index))}
                      />
                      <span className="approval-choice-label">{choice}</span>
                    </label>
                  )
                })}
                {approval.allowFreeform && (
                  <div
                    className={`approval-choice approval-choice-custom${customChecked ? ' selected' : ''}`}
                  >
                    <label
                      className="approval-choice-custom-radio"
                      htmlFor={`${groupId}-custom`}
                      onClick={(event) => {
                        if (event.detail > 0) queueMicrotask(() => customInputRef.current?.focus())
                      }}
                    >
                      <input
                        id={`${groupId}-custom`}
                        type="radio"
                        name={groupId}
                        value="custom"
                        checked={customChecked}
                        onChange={() => changeDraft(selectApprovalCustom(draft))}
                      />
                      <span className="sr-only">Custom answer</span>
                    </label>
                    <input
                      ref={customInputRef}
                      type="text"
                      className="approval-custom-input approval-custom-input-inline"
                      aria-label={`Freeform answer ${approval.title}`}
                      placeholder="Other — write a custom answer..."
                      value={draft.customText}
                      disabled={pending}
                      onMouseDown={() => {
                        if (!customChecked) changeDraft(selectApprovalCustom(draft))
                      }}
                      onChange={(event) =>
                        changeDraft(updateApprovalCustomText(draft, event.target.value))
                      }
                      onKeyDown={handleFreeformKeyDown}
                    />
                  </div>
                )}
              </fieldset>
            )}
            {!hasChoices && approval.allowFreeform && (
              <div className="approval-freeform-only">
                <input
                  ref={customInputRef}
                  type="text"
                  className="approval-custom-input"
                  aria-label={`Freeform answer ${approval.title}`}
                  placeholder="Your answer..."
                  value={draft.customText}
                  disabled={pending}
                  onChange={(event) =>
                    changeDraft(updateApprovalCustomText(draft, event.target.value))
                  }
                  onKeyDown={handleFreeformKeyDown}
                />
              </div>
            )}
          </div>
        </div>
      )}
      <div className="approval-response">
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
          <button type="button" disabled={pending} onClick={() => respond(false)}>
            Deny
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canSubmit}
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
