import { Trash2 } from 'lucide-react'
import { useId, type Ref } from 'react'
import {
  memberRoleSchema,
  type TeamDefinition,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { effectiveProvider } from '../../shared/agent-settings'
import { providerLabel } from '../../shared/provider-runtime'
import { MEMBER_ROLE } from '../../shared/team-values'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import { useProviderProfiles } from '../providers/ProviderContext'
import { AgentDraftCapabilities } from './AgentDraftCapabilities'
import { AgentToolSelection } from './AgentToolSelection'
import { MemberInstructions, MemberName } from './MemberFields'
import { MemberRuntimeFields } from './MemberRuntimeFields'

interface Props {
  id: string
  editorRef: Ref<HTMLElement>
  projectId: string
  team: TeamDefinition
  member: TeamMember
  connection: WorkspaceSnapshot['connection']
  toolCatalog: ToolCatalogEntry[]
  importBlocked: boolean
  change(team: TeamDefinition): void
  remove(): void
}

export function TeamMemberEditor({
  id,
  editorRef,
  projectId,
  team,
  member,
  connection,
  toolCatalog,
  importBlocked,
  change,
  remove,
}: Props) {
  const heading = useId()
  const profiles = useProviderProfiles()
  const name = member.name.trim() || 'Unnamed Agent'
  const coordinator = member.role === MEMBER_ROLE.coordinator
  const updateMember = (next: TeamDefinition, selected: TeamMember) =>
    change({
      ...next,
      members: next.members.map((item) => (item.id === selected.id ? selected : item)),
    })
  const update = (selected: TeamMember) => updateMember(team, selected)

  return (
    <section
      className="team-agent-editor"
      id={id}
      ref={editorRef}
      tabIndex={-1}
      aria-labelledby={heading}
    >
      <h3 id={heading}>{name}</h3>
      <div className="team-agent-identity">
        <MemberName member={member} change={update} />
        {coordinator ? (
          <div className="field">
            Role
            <span className="team-fixed-role">Coordinator</span>
          </div>
        ) : (
          <label className="field">
            Role
            <select
              value={member.role}
              onChange={(event) =>
                update({ ...member, role: memberRoleSchema.parse(event.target.value) })
              }
            >
              <option value={MEMBER_ROLE.specialist}>Specialist</option>
              <option value={MEMBER_ROLE.implementer}>Implementer</option>
              <option value={MEMBER_ROLE.reviewer}>Reviewer</option>
            </select>
          </label>
        )}
      </div>
      <MemberInstructions member={member} change={update} />
      <details className="team-disclosure">
        <summary>
          Runtime{' '}
          <span className="muted">{providerLabel(effectiveProvider(team, member), profiles)}</span>
        </summary>
        <div className="team-disclosure-content">
          <MemberRuntimeFields
            team={team}
            member={member}
            connection={connection}
            change={update}
          />
        </div>
      </details>
      <details className="team-disclosure">
        <summary>
          Capabilities <span className="muted">Skills, MCP and tools</span>
        </summary>
        <div className="team-disclosure-content">
          <AgentDraftCapabilities
            projectId={projectId}
            team={team}
            member={member}
            saveLabel="Save Team"
            blocked={importBlocked}
            change={updateMember}
          />
          <AgentToolSelection team={team} member={member} catalog={toolCatalog} change={update} />
        </div>
      </details>
      {!coordinator && (
        <button type="button" className="team-remove-agent text-link" onClick={remove}>
          <Trash2 size={14} aria-hidden="true" />
          Remove Agent
        </button>
      )}
    </section>
  )
}
