import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Approval, Discussion, Project } from '../../shared/contracts'
import { APPROVAL_KIND } from '../../shared/runtime-values'
import { ApprovalCard } from './ApprovalCard'
import {
  approvalSelection,
  defaultApprovalDetailsExpanded,
  EMPTY_APPROVAL_DRAFT,
  type ApprovalDraft,
  type ApprovalSelection,
} from './approval-queue'
import './approval-queue.css'
import type { ToolGrantScope } from '../../shared/tool-settings'

interface Props {
  approvals: Approval[]
  discussions: Discussion[]
  projects: Project[]
  drafts: Record<string, ApprovalDraft>
  changeDraft(id: string, draft: ApprovalDraft): void
  openDiscussion(approval: Approval): void
  respond(approval: Approval, approved: boolean, scope?: ToolGrantScope): Promise<boolean>
  focusComposer(): void
}

export function ApprovalQueue({
  approvals,
  discussions,
  projects,
  drafts,
  changeDraft,
  openDiscussion,
  respond,
  focusComposer,
}: Props) {
  const panel = useRef<HTMLElement>(null)
  const responding = useRef<string | null>(null)
  const focusAfterResponse = useRef<string | null>(null)
  const [pending, setPending] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [scopes, setScopes] = useState<Record<string, ToolGrantScope>>({})
  const [selection, setSelection] = useState<ApprovalSelection>({
    id: approvals[0]?.id,
    index: 0,
  })
  const selected = approvalSelection(approvals, selection)
  const approval = approvals[selected.index]

  useLayoutEffect(() => {
    if (selected.id !== selection.id || selected.index !== selection.index) setSelection(selected)
    if (!focusAfterResponse.current || selected.id === focusAfterResponse.current) return
    const active = document.activeElement
    if (active === document.body || (active && panel.current?.contains(active))) {
      if (panel.current) panel.current.focus()
      else focusComposer()
    }
    focusAfterResponse.current = null
  }, [selected.id, selected.index, selection.id, selection.index, focusComposer])

  const submit = async (
    request: Approval,
    approved: boolean,
    scope?: ToolGrantScope,
  ): Promise<void> => {
    if (responding.current) return
    responding.current = request.id
    focusAfterResponse.current = request.id
    setPending(true)
    try {
      if (!(await respond(request, approved, scope))) focusAfterResponse.current = null
    } finally {
      responding.current = null
      setPending(false)
    }
  }
  const move = (offset: number): void => {
    const index = selected.index + offset
    const next = approvals[index]
    if (!pending && next) setSelection({ id: next.id, index })
  }
  if (!approval) return null
  const question = approval.kind === APPROVAL_KIND.question

  return (
    <section
      className={`approval-queue${question ? ' approval-queue-question' : ''}`}
      aria-label="Pending approvals"
      tabIndex={-1}
      ref={panel}
    >
      <div className="approval-inbox-heading">
        <span role="status" aria-atomic="true">
          {approvals.length} {approvals.length === 1 ? 'approval needs' : 'approvals need'} your
          attention
        </span>
        <nav
          className="approval-navigation"
          aria-label="Approval requests"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            move(event.key === 'ArrowLeft' ? -1 : 1)
          }}
        >
          <button
            type="button"
            className="icon-button"
            aria-label="Previous approval"
            disabled={pending || selected.index === 0}
            onClick={() => move(-1)}
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <span aria-label={`Request ${selected.index + 1} of ${approvals.length}`}>
            {selected.index + 1} / {approvals.length}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Next approval"
            disabled={pending || selected.index === approvals.length - 1}
            onClick={() => move(1)}
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </nav>
      </div>
      <ApprovalCard
        key={approval.id}
        approval={approval}
        project={projects.find((item) => item.id === approval.projectId)}
        discussion={discussions.find((item) => item.id === approval.discussionId)}
        draft={drafts[approval.id] ?? EMPTY_APPROVAL_DRAFT}
        expanded={expanded[approval.id] ?? defaultApprovalDetailsExpanded(approval)}
        pending={pending}
        scope={scopes[approval.id] ?? approval.tool?.defaultScope ?? 'once'}
        changeDraft={(next) => changeDraft(approval.id, next)}
        changeScope={(scope) => setScopes((current) => ({ ...current, [approval.id]: scope }))}
        changeExpanded={(open) => setExpanded((current) => ({ ...current, [approval.id]: open }))}
        openDiscussion={() => openDiscussion(approval)}
        respond={(approved, scope) => void submit(approval, approved, scope)}
      />
    </section>
  )
}
