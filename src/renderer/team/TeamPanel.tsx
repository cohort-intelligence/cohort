import { Plus, Upload, Download, Save } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import {
  errorMessage,
  teamSchema,
  type Project,
  type TeamDefinition,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { MEMBER_ROLE, TEAM_LIMITS } from '../../shared/team-values'
import { effortError } from './MemberRuntimeFields'
import { PluginEditor } from './PluginEditor'
import { normalizePluginFields, roleLabels, teamDefinitionInput } from './team-editor'
import { createTeamDraft, teamDraftDirty, teamDraftStale, type TeamDraft } from './team-drafts'
import { ToolSettingsEditor } from './ToolSettingsEditor'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import { TeamDefaultsEditor } from './TeamDefaultsEditor'
import { useProviderModels, useProviderProfiles } from '../providers/ProviderContext'
import { TeamMemberEditor } from './TeamMemberEditor'

interface Props {
  project: Project
  connection: WorkspaceSnapshot['connection']
  draft: TeamDraft
  changeDraft(update: (current: TeamDraft) => TeamDraft): void
  save(team: TeamDefinition, acknowledgePluginRisk: boolean): Promise<boolean>
  importTeam(): Promise<boolean>
  exportTeam(): Promise<boolean>
  toolCatalog?: ToolCatalogEntry[]
  createAgent(): void
  createdMemberId?: string
  selectedMemberRequest?: { memberId: string; requestId: number }
}

export function TeamPanel({
  project,
  connection,
  draft,
  changeDraft,
  save,
  importTeam,
  exportTeam,
  toolCatalog = [],
  createAgent,
  createdMemberId,
  selectedMemberRequest,
}: Props) {
  const providers = useProviderProfiles()
  const { connections } = useProviderModels()
  const { team, configuration, advanced, error, saving } = draft
  const dirty = teamDraftDirty(draft)
  const stale = teamDraftStale(draft, project.team)
  const id = useId()
  const editor = useRef<HTMLElement>(null)
  const coordinatorRow = useRef<HTMLButtonElement>(null)
  const [selectedId, select] = useState<string>()
  const coordinator = team.members.find((member) => member.role === MEMBER_ROLE.coordinator)
  const selected =
    team.members.find((member) => member.id === selectedId) ?? coordinator ?? team.members[0]
  const createdMember = project.team.members.find((member) => member.id === createdMemberId)
  const createdInDraft = team.members.some((member) => member.id === createdMemberId)
  const focusedCreatedMember = useRef<string | null>(null)
  useEffect(() => {
    if (
      advanced ||
      !createdMemberId ||
      !createdInDraft ||
      focusedCreatedMember.current === createdMemberId
    )
      return
    if (selected?.id !== createdMemberId) {
      select(createdMemberId)
      return
    }
    if (editor.current?.checkVisibility()) {
      focusedCreatedMember.current = createdMemberId
      editor.current.scrollIntoView({ block: 'nearest' })
      editor.current.focus({ preventScroll: true })
    }
  }, [advanced, createdInDraft, createdMemberId, selected?.id])
  const handledMemberRequest = useRef<number | null>(null)
  useEffect(() => {
    if (
      advanced ||
      !selectedMemberRequest ||
      handledMemberRequest.current === selectedMemberRequest.requestId ||
      !team.members.some((member) => member.id === selectedMemberRequest.memberId)
    )
      return
    if (selected?.id !== selectedMemberRequest.memberId) {
      select(selectedMemberRequest.memberId)
      return
    }
    if (editor.current?.checkVisibility()) {
      handledMemberRequest.current = selectedMemberRequest.requestId
      editor.current.scrollIntoView({ block: 'nearest' })
      editor.current.focus({ preventScroll: true })
    }
  }, [advanced, selected?.id, selectedMemberRequest, team.members])
  const setError = (error: string | null): void => changeDraft((current) => ({ ...current, error }))
  const change = (next: TeamDefinition): void => {
    changeDraft((current) =>
      current.advanced || current.saving
        ? current
        : { ...current, team: next, configuration: JSON.stringify(next, null, 2), error: null },
    )
  }
  const switchEditor = (): void => {
    if (!advanced) {
      changeDraft((current) => ({
        ...current,
        configuration: JSON.stringify(current.team, null, 2),
        advanced: true,
      }))
      return
    }
    const input = teamDefinitionInput(team, true, configuration)
    if (input.error !== null) {
      setError(input.error)
      return
    }
    const parsed = teamSchema.safeParse(input.definition)
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    changeDraft((current) => ({
      ...current,
      team: parsed.data,
      advanced: false,
      error: null,
    }))
  }
  const submit = async (): Promise<void> => {
    if (saving) return
    if (stale) {
      setError('Saved Team changed. Discard this draft to load the current configuration.')
      return
    }
    setError(null)
    const input = teamDefinitionInput(normalizePluginFields(team), advanced, configuration)
    if (input.error !== null) {
      setError(input.error)
      return
    }
    const parsed = teamSchema.safeParse(input.definition)
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    const savedCoordinator = project.team.members.find(
      (member) => member.role === MEMBER_ROLE.coordinator,
    )!
    if (
      !parsed.data.members.some(
        (member) => member.id === savedCoordinator.id && member.role === MEMBER_ROLE.coordinator,
      )
    ) {
      setError('The existing Coordinator cannot be removed, replaced or assigned a different role.')
      return
    }
    const capabilityError = parsed.data.members
      .map((member) => effortError(member, connection, parsed.data, providers, connections))
      .find(Boolean)
    if (capabilityError) {
      setError(capabilityError)
      return
    }
    changeDraft((current) => ({ ...current, saving: true }))
    try {
      if (await save(parsed.data, true)) changeDraft(() => createTeamDraft(parsed.data))
      else
        setError(
          'Team was not saved. See the workspace error for the backend reason; your edits remain here.',
        )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      changeDraft((current) => ({ ...current, saving: false }))
    }
  }

  return (
    <section className="team-panel" aria-labelledby={`${id}-heading`}>
      <div className="team-toolbar">
        <h2 id={`${id}-heading`}>Agent Team</h2>
        <div className="actions">
          <button
            type="button"
            disabled={
              saving ||
              project.team.members.length >= TEAM_LIMITS.members ||
              Boolean(project.settingsError)
            }
            onClick={createAgent}
          >
            <Plus size={15} aria-hidden="true" />
            New Agent
          </button>
          {(dirty || stale) && (
            <button
              type="button"
              disabled={saving}
              onClick={() => changeDraft(() => createTeamDraft(project.team))}
            >
              Discard Team changes
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={saving || stale}
            onClick={() => void submit()}
          >
            <Save size={15} aria-hidden="true" />
            {saving ? 'Saving...' : 'Save Team'}
          </button>
          <button type="button" disabled={saving} onClick={switchEditor}>
            {advanced ? 'Use visual editor' : 'Edit JSON'}
          </button>
        </div>
      </div>
      {createdMember && (
        <p className="draft-status" role="status">
          Created {createdMember.name}.
          {!createdInDraft &&
            ' Your unsaved Team draft is unchanged. The new Agent is available in chat.'}
        </p>
      )}
      {dirty && (
        <p className="draft-status" role="status">
          Unsaved Team changes. Save Team to apply all edits.
        </p>
      )}
      {stale && (
        <p className="warning" role="alert">
          Saved Team changed elsewhere. Your draft is retained, but cannot overwrite the updated
          configuration. Discard changes to load it.
        </p>
      )}
      {error && (
        <pre className="error" role="alert">
          {error}
        </pre>
      )}
      <fieldset className="team-fields" disabled={saving}>
        <legend className="sr-only">Team configuration</legend>
        {team.members.length > TEAM_LIMITS.members && (
          <p role="alert">
            This saved team exceeds the eight-agent limit. Remove members and save before running
            agents.
          </p>
        )}
        <div hidden={advanced} className="team-visual-editor">
          <div className="team-agent-layout">
            <section className="team-roster" aria-labelledby={`${id}-roster`}>
              <div className="team-roster-heading">
                <h3 id={`${id}-roster`}>Agents</h3>
                <span className="muted">
                  {team.members.length}/{TEAM_LIMITS.members} members
                </span>
              </div>
              <ul>
                {team.members.map((member) => {
                  const name = member.name.trim() || 'Unnamed Agent'
                  const role = roleLabels[member.role]
                  return (
                    <li key={member.id}>
                      <button
                        type="button"
                        ref={member === coordinator ? coordinatorRow : undefined}
                        aria-pressed={selected?.id === member.id}
                        aria-controls={`${id}-editor`}
                        onClick={() => select(member.id)}
                      >
                        <span>{name}</span>
                        {name !== role && <small className="muted">{role}</small>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
            {selected && (
              <TeamMemberEditor
                key={selected.id}
                id={`${id}-editor`}
                editorRef={editor}
                projectId={project.id}
                team={team}
                member={selected}
                connection={connection}
                toolCatalog={toolCatalog}
                importBlocked={advanced || saving || stale}
                change={change}
                remove={() => {
                  if (selected.role === MEMBER_ROLE.coordinator) return
                  coordinatorRow.current?.focus()
                  select(undefined)
                  change({
                    ...team,
                    members: team.members.filter((member) => member.id !== selected.id),
                  })
                }}
              />
            )}
          </div>
          <details className="team-disclosure team-shared-settings">
            <summary>
              Team settings <span className="muted">Defaults, definitions and permissions</span>
            </summary>
            <div className="team-disclosure-content">
              <TeamDefaultsEditor team={team} connection={connection} change={change} />
              <h3>Plugin definitions</h3>
              <PluginEditor team={team} change={change} />
              <ToolSettingsEditor
                value={team.tools}
                catalog={toolCatalog}
                change={(tools) => change({ ...team, tools })}
              />
            </div>
          </details>
        </div>
        {advanced && (
          <label className="field">
            Team Definition (JSON)
            <textarea
              className="configuration mono"
              aria-label="Team Definition JSON"
              rows={20}
              value={configuration}
              onChange={(event) => {
                const configuration = event.target.value
                changeDraft((current) => ({
                  ...current,
                  configuration,
                  error: null,
                }))
              }}
            />
          </label>
        )}
        <div className="team-file-actions">
          <div className="actions">
            <button type="button" onClick={() => void importTeam()}>
              <Upload size={15} aria-hidden="true" />
              Import Team
            </button>
            <button type="button" onClick={() => void exportTeam()}>
              <Download size={15} aria-hidden="true" />
              Export Team
            </button>
          </div>
          <p className="muted">
            Keep credentials in Providers or the process environment, never in Team definitions.
          </p>
        </div>
      </fieldset>
    </section>
  )
}
