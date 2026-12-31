import { useEffect, useRef } from 'react'
import { Save, Settings2 } from 'lucide-react'
import {
  errorMessage,
  teamSchema,
  type AgentRun,
  type Project,
  type TeamDefinition,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import {
  agentDraftDirty,
  agentDraftStale,
  createAgentCardDraft,
  type AgentCardDraft,
} from '../../shared/agent-drafts'
import { AGENT_RUN_OWNER } from '../../shared/runtime-values'
import { effortError, MemberFields } from './MemberFields'
import { runPhaseLabel } from '../workspace/runtime-feedback'
import { MemberRuntimeFields } from './MemberRuntimeFields'
import { AgentToolSelection } from './AgentToolSelection'
import { AgentDraftCapabilities } from './AgentDraftCapabilities'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import { useProviderModels, useProviderProfiles } from '../providers/ProviderContext'

export type AgentSettingsSection = 'runtime' | 'plugins' | 'tools'

export interface AgentCardProps {
  project: Project
  member: TeamMember
  connection: WorkspaceSnapshot['connection']
  run?: AgentRun
  draft: AgentCardDraft
  changeDraft(update: (current: AgentCardDraft) => AgentCardDraft): void
  save(team: TeamDefinition, acknowledgePluginRisk: boolean): Promise<boolean>
  manageTeam(): void
  toolCatalog?: ToolCatalogEntry[]
  section?: AgentSettingsSection
}

export function AgentCard({
  project,
  member,
  connection,
  run,
  draft,
  changeDraft,
  save,
  manageTeam,
  toolCatalog = [],
  section,
  summary,
  cancel,
  remove,
}: AgentCardProps & { summary?: React.ReactNode; cancel?(): void; remove?(): void }) {
  const providers = useProviderProfiles()
  const { connections } = useProviderModels()
  const { saving, error } = draft
  const profile = draft.value.member
  const pluginTeam = {
    ...project.team,
    plugins: draft.value.plugins,
    defaults: { ...project.team.defaults, plugins: draft.value.defaultPlugins },
  }
  const dirty = agentDraftDirty(draft)
  const stale = agentDraftStale(draft, project.team, member)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error || stale) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [error, stale])
  const setError = (error: string | null): void => changeDraft((current) => ({ ...current, error }))
  const setProfile = (profile: TeamMember): void =>
    changeDraft((current) => ({
      ...current,
      value: { ...current.value, member: profile },
      error: null,
    }))

  const submit = async (): Promise<void> => {
    if (saving) return
    if (stale) {
      setError('Saved configuration changed. Reload the saved configuration before saving.')
      return
    }
    setError(null)
    const parsed = teamSchema.safeParse({
      ...project.team,
      plugins: pluginTeam.plugins,
      members: project.team.members.map((item) => (item.id === member.id ? profile : item)),
    })
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    const capabilityError = effortError(profile, connection, parsed.data, providers, connections)
    if (capabilityError) {
      setError(capabilityError)
      return
    }
    changeDraft((current) => ({ ...current, saving: true }))
    try {
      if (!(await save(parsed.data, true)))
        setError(
          'Agent configuration was not saved. See the workspace error for the backend reason; your edits remain here.',
        )
      else {
        const savedMember = parsed.data.members.find((item) => item.id === member.id)!
        changeDraft(() => createAgentCardDraft(parsed.data, savedMember))
      }
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      changeDraft((current) => ({ ...current, saving: false }))
    }
  }

  return (
    <aside
      className="agent-card"
      aria-label={section ? `Settings for ${member.name}` : 'Agent Card'}
    >
      <header className="agent-card-header">
        {section && <span className="eyebrow">Agent settings</span>}
        <h2>{member.name}</h2>
        {(!section || run) && (
          <p className="agent-run" role="status">
            {run
              ? `Busy / ${run.owner === AGENT_RUN_OWNER.user ? 'User' : 'Coordinator'} invocation / ${runPhaseLabel(run.phase)}`
              : 'Available / no active invocation'}
          </p>
        )}
      </header>
      <div className="agent-card-body">
        {dirty && (
          <p className="draft-status" role="status">
            Unsaved changes. Save Agent to apply to all project discussions.
          </p>
        )}
        <div ref={feedback}>
          {stale && (
            <p className="warning" role="alert">
              Saved Agent or shared configuration changed elsewhere. Your draft is retained, but
              cannot overwrite the updated configuration. Load the saved configuration to continue.
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
        {summary && <div className="member-summary">{summary}</div>}
        <fieldset className="agent-card-fields" disabled={saving || Boolean(run)}>
          {!section && (
            <MemberFields
              team={pluginTeam}
              member={profile}
              connection={connection}
              change={setProfile}
            />
          )}
          {section === 'runtime' && (
            <MemberRuntimeFields
              team={pluginTeam}
              member={profile}
              connection={connection}
              change={setProfile}
            />
          )}
          {(!section || section === 'plugins') && (
            <details className="team-disclosure" open={Boolean(section)}>
              <summary>Skills &amp; MCP · Add from library</summary>
              <AgentDraftCapabilities
                projectId={project.id}
                team={pluginTeam}
                member={profile}
                saveLabel="Save Agent"
                blocked={saving || stale}
                change={(team, member) =>
                  changeDraft((current) => ({
                    ...current,
                    value: { ...current.value, plugins: team.plugins, member },
                    error: null,
                  }))
                }
              />
            </details>
          )}
          {(!section || section === 'tools') && (
            <AgentToolSelection
              team={pluginTeam}
              member={profile}
              catalog={toolCatalog}
              change={setProfile}
            />
          )}
        </fieldset>
      </div>
      <div className="actions agent-card-actions">
        {remove && (
          <button type="button" className="text-link danger" disabled={saving} onClick={remove}>
            Remove Agent
          </button>
        )}
        {(dirty || stale) && (section !== 'runtime' || stale) && (
          <button
            disabled={saving}
            onClick={() => changeDraft(() => createAgentCardDraft(project.team, member))}
          >
            {section === 'runtime' ? 'Reload saved settings' : 'Discard changes'}
          </button>
        )}
        <button disabled={saving} onClick={manageTeam}>
          <Settings2 size={14} />
          Manage Team
        </button>
        {cancel && (
          <button disabled={saving} onClick={cancel}>
            Cancel
          </button>
        )}
        <button
          className="primary"
          disabled={saving || stale || Boolean(run)}
          onClick={() => void submit()}
        >
          <Save size={14} />
          {saving ? 'Saving...' : 'Save Agent'}
        </button>
      </div>
    </aside>
  )
}
