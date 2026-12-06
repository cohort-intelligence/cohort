import { useId, useRef, useState } from 'react'
import { ChevronDown, ShieldCheck } from 'lucide-react'
import type { Discussion, Project, WorkspaceCommand } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { isPersonal } from '../../shared/personal'
import { toolModeSchema, type ToolMode, type ToolPolicy } from '../../shared/tool-settings'
import { Popover } from '../components/Popover'
import './tool-permissions.css'

interface Props {
  project: Project
  discussion: Discussion
  policies: ToolPolicy[]
  command(command: WorkspaceCommand): Promise<boolean>
}

export function ToolPermissionsControl({ project, discussion, policies, command }: Props) {
  const id = useId()
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const current = policies.find(
    (policy) => policy.projectId === project.id && policy.discussionId === discussion.id,
  )
  const projectPolicy = policies.find(
    (policy) => policy.projectId === project.id && policy.discussionId === null,
  )
  const mode = current?.mode ?? 'manual'
  const label = mode === 'allow_all' ? 'Allow all' : 'Manual'
  const execute = async (value: WorkspaceCommand) => {
    if (submitting.current) return
    submitting.current = true
    setPending(true)
    try {
      await command(value)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  const changeMode = (mode: ToolMode) =>
    void execute({ type: COMMAND.setToolMode, discussionId: discussion.id, mode })
  const personal = isPersonal(project)
  const spaceLabel = personal ? 'Instant' : 'Project'
  const spaceLower = personal ? 'Instant' : 'project'
  const grants = (scope: 'discussion' | 'project', policy: ToolPolicy | undefined) => {
    const canClear = Boolean(
      policy?.grants.length || (scope === 'discussion' && policy?.mode === 'allow_all'),
    )
    return (
      <section aria-label={`${scope === 'project' ? spaceLabel : 'Discussion'} tool grants`}>
        <div className="tool-grant-heading">
          <h4>{scope === 'project' ? `${spaceLabel} grants` : 'Discussion grants'}</h4>
          {canClear && (
            <button
              type="button"
              className="text-link"
              disabled={pending}
              onClick={() =>
                void execute({
                  type: COMMAND.revokeToolApprovals,
                  discussionId: discussion.id,
                  scope,
                })
              }
            >
              {scope === 'project'
                ? `Revoke all ${spaceLower} tool grants`
                : 'Reset discussion permissions'}
            </button>
          )}
        </div>
        {policy?.grants.length ? (
          <ul className="tool-grant-list">
            {policy.grants.map((grant) => (
              <li key={grant.toolId}>
                <code title={`Granted ${new Date(grant.approvedAt).toLocaleString()}`}>
                  {grant.toolId}
                </code>
                <button
                  type="button"
                  className="text-link"
                  disabled={pending}
                  aria-label={`Revoke ${scope} approval for ${grant.toolId}`}
                  onClick={() =>
                    void execute({
                      type: COMMAND.revokeToolApprovals,
                      discussionId: discussion.id,
                      scope,
                      toolId: grant.toolId,
                    })
                  }
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No saved tool grants.</p>
        )}
      </section>
    )
  }
  return (
    <Popover
      label="Tool permissions"
      className="tool-permissions-popover"
      triggerProps={{
        className: `tool-permission-trigger ${mode === 'allow_all' ? 'allow-all' : ''}`,
        'data-slash-trigger': 'permissions',
        'aria-label': `Tool permissions: ${label}`,
      }}
      trigger={
        <>
          <ShieldCheck size={14} />
          <span>{label}</span>
          <ChevronDown size={12} />
        </>
      }
    >
      {() => (
        <div className="tool-permissions-content">
          <label className="field" htmlFor={`${id}-mode`}>
            Permission mode
            <select
              id={`${id}-mode`}
              aria-label="Permission mode"
              aria-describedby={mode === 'allow_all' ? `${id}-warning` : undefined}
              value={mode}
              disabled={pending || discussion.archived}
              onChange={(event) => changeMode(toolModeSchema.parse(event.target.value))}
            >
              <option value="manual">Manual</option>
              <option value="allow_all">Allow all (this discussion)</option>
            </select>
          </label>
          {mode === 'allow_all' && (
            <p className="warning" id={`${id}-warning`}>
              Enabled tools run without asking. Deny rules and disabled tools still apply; this is
              not an OS sandbox.
            </p>
          )}
          {grants('discussion', current)}
          {grants('project', projectPolicy)}
        </div>
      )}
    </Popover>
  )
}
