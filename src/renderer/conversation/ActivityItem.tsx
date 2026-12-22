import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  FilePenLine,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  LoaderCircle,
  Plug,
  Search,
  ShieldCheck,
  ShieldX,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { Activity } from '../../shared/contracts'
import { ACTIVITY_KIND, ACTIVITY_STATUS } from '../../shared/runtime-values'
import type { ToolAuthorizationSource } from '../../shared/tool-settings'
import { TimelineTime, useTimelineTimestamp } from './TimelineTime'
import { describeToolCall } from './tool-activity'

interface Props {
  activity: Activity
  memberName: string
  projectPath: string
  toolProvider?: string
  showActor?: boolean
  onExpand?(): void
}

const statusIcons = {
  running: LoaderCircle,
  complete: Check,
  failed: CircleAlert,
  denied: CircleSlash,
}

const toolStatuses = { running: 'Running', failed: 'Failed', denied: 'Denied' }
const toolAuthorizationLabels = {
  once: 'This call only',
  discussion: 'Saved discussion grant',
  project: 'Saved project grant',
  allow_all: 'Allow all for this discussion',
  auto: 'Configured Auto rule',
} satisfies Record<ToolAuthorizationSource, string>
const toolIcons = {
  file: FileText,
  folder: FolderOpen,
  edit: FilePenLine,
  search: Search,
  git: GitBranch,
  terminal: Terminal,
  web: Globe,
  skill: BookOpen,
  tool: Wrench,
  mcp: Plug,
}

function CommandSummary({ action, target }: { action: string; target?: string }) {
  const summary = useRef<HTMLSpanElement>(null)
  const purpose = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const row = summary.current
    const text = purpose.current
    if (!row || !text) return
    // Clamp only overflowing purposes so the command follows the last line of shorter ones.
    let width = -1
    const measure = () => {
      if (row.clientWidth === width) return
      width = row.clientWidth
      row.classList.remove('is-clamped')
      const lineHeight = parseFloat(getComputedStyle(row).lineHeight)
      row.classList.toggle('is-clamped', text.getBoundingClientRect().height > 3 * lineHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [action])
  return (
    <span ref={summary} className="tool-activity-description tool-activity-command">
      <span ref={purpose} className="tool-activity-action">
        {action}
      </span>{' '}
      {target && <code className="tool-activity-target">{target}</code>}
    </span>
  )
}

export function ActivityItem({
  activity,
  memberName,
  projectPath,
  toolProvider,
  showActor = true,
  onExpand,
}: Props) {
  const approval = activity.kind === ACTIVITY_KIND.approval
  const tool = activity.kind === ACTIVITY_KIND.tool
  const { label, status, toolArguments, toolAuthorization } = activity
  const running = status === ACTIVITY_STATUS.running
  const complete = status === ACTIVITY_STATUS.complete
  const presentation = useMemo(
    () => (tool ? describeToolCall(label, toolArguments, projectPath, toolProvider) : undefined),
    [label, projectPath, tool, toolArguments, toolProvider],
  )
  const { ref, visible: showTime, onContextMenu } = useTimelineTimestamp<HTMLDetailsElement>()
  const Icon = approval
    ? complete
      ? ShieldCheck
      : ShieldX
    : complete && presentation
      ? toolIcons[presentation.icon]
      : statusIcons[status]
  return (
    <details
      ref={ref}
      className={`activity-entry ${activity.status}${approval ? ' approval-record' : ''}${tool ? ' tool-activity-entry' : ''}`}
      data-timeline-id={activity.id}
      onContextMenu={onContextMenu}
      onToggle={(event) => {
        if (event.currentTarget.open) onExpand?.()
      }}
    >
      <summary aria-description={tool && complete ? 'Tool completed' : undefined}>
        <Icon
          className={running ? 'activity-icon activity-spinner' : 'activity-icon'}
          size={14}
          aria-hidden="true"
        />
        {presentation ? (
          <>
            {presentation.icon === 'terminal' ? (
              <CommandSummary action={presentation.action} target={presentation.target} />
            ) : (
              <span className="tool-activity-description">
                <span className="tool-activity-action">{presentation.action}</span>
                {presentation.target && (
                  <code className="tool-activity-target">{presentation.target}</code>
                )}
              </span>
            )}
            {!complete && <span className="tool-activity-status">{toolStatuses[status]}</span>}
            {showActor && <span className="tool-activity-actor">{memberName}</span>}
          </>
        ) : (
          <span className="activity-entry-label">
            {memberName} / {activity.label || 'Tool operation'}
          </span>
        )}
        {!approval && !tool && activity.status !== ACTIVITY_STATUS.complete && (
          <span className="activity-state">{activity.status}</span>
        )}
        <ChevronRight className="timeline-chevron" size={13} aria-hidden="true" />
        {showTime && <TimelineTime createdAt={activity.createdAt} />}
      </summary>
      {tool ? (
        <dl className="activity-tool-details">
          <dt>Tool</dt>
          <dd className="activity-tool-identity">
            <code>{activity.label || 'Not available.'}</code>
            <span>{memberName}</span>
          </dd>
          <dt>Arguments</dt>
          <dd>
            <pre>{activity.toolArguments ?? 'Not available.'}</pre>
          </dd>
          {!running && (
            <>
              <dt>Result</dt>
              <dd>
                <pre>{activity.toolResult || activity.detail || 'No text result.'}</pre>
              </dd>
            </>
          )}
          {toolAuthorization && (
            <>
              <dt>Authorization</dt>
              <dd>{toolAuthorizationLabels[toolAuthorization]}</dd>
            </>
          )}
        </dl>
      ) : (
        <pre>{activity.detail || 'No additional detail.'}</pre>
      )}
    </details>
  )
}
