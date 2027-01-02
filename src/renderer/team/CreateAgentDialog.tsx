import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import {
  errorMessage,
  type Project,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { createUserAgentSchema } from '../../shared/agent-setup'
import { COMMAND } from '../../shared/command-types'
import { assignPlugin, assignPlugins, effectiveProvider } from '../../shared/agent-settings'
import { providerLabel } from '../../shared/provider-runtime'
import { TEAM_LIMITS } from '../../shared/team-values'
import { useAsyncAction } from '../components/useAsyncAction'
import { useNativeDialog } from '../components/useNativeDialog'
import {
  ProviderModelsContext,
  useProviderModels,
  useProviderProfiles,
} from '../providers/ProviderContext'
import { AgentCapabilityPicker } from './AgentCapabilityPicker'
import { AgentToolSelection } from './AgentToolSelection'
import { AgentCapabilityImportActions } from './AgentCapabilityImportActions'
import { effortError, MemberRuntimeFields } from './MemberRuntimeFields'

interface Props {
  project: Project
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  created(memberId: string): void
  close(): void
  member: TeamMember
  change(member: TeamMember): void
  configureProvider(): void
  title?: string
  skipped?: string[]
  suspended?: boolean
}

export function CreateAgentDialog({
  project,
  snapshot,
  updateSnapshot,
  created,
  close,
  member,
  change: setMember,
  configureProvider,
  title = 'New Agent',
  skipped,
  suspended = false,
}: Props) {
  const id = useId()
  const nameField = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const bodyScroll = useRef(0)
  const dialog = useNativeDialog(nameField)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (suspended && element.open) element.close('import-handoff')
    else if (!suspended && !element.open) {
      element.showModal()
      if (body.current) body.current.scrollTop = bodyScroll.current
    }
  }, [dialog, suspended])
  const profiles = useProviderProfiles()
  const modelCatalogue = useProviderModels()
  const { connections } = modelCatalogue
  const [error, setError] = useState<string | null>(null)
  const feedback = useRef<HTMLParagraphElement>(null)
  const limitReached = project.team.members.length >= TEAM_LIMITS.members
  const blocked = snapshot.settings?.globalError ?? project.settingsError
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(null),
    onError: (failure) => setError(errorMessage(failure)),
  })
  useEffect(() => {
    if (error) feedback.current?.focus()
  }, [error])
  const submit = (): void => {
    void execute(async () => {
      const parsed = createUserAgentSchema.safeParse(member)
      if (!parsed.success)
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('\n'),
        )
      const invalidRuntime = effortError(
        member,
        snapshot.connection,
        project.team,
        profiles,
        connections,
      )
      if (invalidRuntime) throw new Error(invalidRuntime)
      const next = await window.cohort.command({
        type: COMMAND.createAgent,
        projectId: project.id,
        agent: parsed.data,
      })
      updateSnapshot(next)
      dialog.current?.close()
      created(parsed.data.id)
    })
  }

  return (
    <dialog
      ref={dialog}
      className="modal agent-create-dialog team-drawer"
      hidden={suspended}
      aria-labelledby={`${id}-title`}
      closedby={busy ? 'none' : 'closerequest'}
      onClose={(event) => {
        if (event.currentTarget.returnValue === 'import-handoff')
          event.currentTarget.returnValue = ''
        else close()
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
    >
      <ProviderModelsContext.Provider value={{ ...modelCatalogue, manage: configureProvider }}>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
          onInput={() => setError(null)}
          aria-busy={busy}
        >
          <header className="agent-create-header">
            <h2 id={`${id}-title`}>{title}</h2>
          </header>
          <div
            ref={body}
            className="agent-create-body"
            onScroll={(event) => {
              if (!suspended) bodyScroll.current = event.currentTarget.scrollTop
            }}
          >
            <fieldset className="agent-card-fields" disabled={busy}>
              {skipped?.length ? (
                <p className="warning">
                  Not added from template: {skipped.join('; ')}. Review Skills and MCP below before
                  creating.
                </p>
              ) : null}
              <label className="field">
                Name (required)
                <input
                  ref={nameField}
                  name="name"
                  required
                  maxLength={TEAM_LIMITS.memberName}
                  value={member.name}
                  onChange={(event) => setMember({ ...member, name: event.target.value })}
                />
              </label>
              <label className="field">
                Instructions (required)
                <textarea
                  name="prompt"
                  required
                  rows={4}
                  maxLength={TEAM_LIMITS.prompt}
                  value={member.prompt}
                  onChange={(event) => setMember({ ...member, prompt: event.target.value })}
                />
              </label>
              <details className="agent-create-advanced">
                <summary>
                  Runtime and advanced settings
                  <span className="muted">
                    {providerLabel(effectiveProvider(project.team, member), profiles)} /{' '}
                    {member.model ?? 'Runtime default'}
                  </span>
                </summary>
                <MemberRuntimeFields
                  team={project.team}
                  member={member}
                  connection={snapshot.connection}
                  change={setMember}
                />
                <AgentToolSelection
                  team={project.team}
                  member={member}
                  catalog={snapshot.toolCatalog ?? []}
                  change={setMember}
                />
              </details>
              <AgentCapabilityPicker
                team={project.team}
                member={member}
                saveLabel="Create Agent"
                selectAll={(plugins) =>
                  setMember(
                    assignPlugins(
                      project.team,
                      member,
                      plugins.map((plugin) => plugin.id),
                      true,
                    ),
                  )
                }
                clearAll={(ids) => setMember(assignPlugins(project.team, member, ids, false))}
                toggle={(id, selected) =>
                  setMember(assignPlugin(project.team, member, id, selected))
                }
              />
              <AgentCapabilityImportActions
                projectId={project.id}
                team={project.team}
                member={member}
                saveLabel="Create Agent"
                change={(_team, member) => setMember(member)}
                blocked={busy}
              />
            </fieldset>
            {error && (
              <p className="error" role="alert" ref={feedback} tabIndex={-1}>
                {error}
              </p>
            )}
            {(blocked || limitReached) && (
              <p className="warning" role="alert">
                {blocked ??
                  `A Team can contain at most ${TEAM_LIMITS.members} Agents, including its Coordinator.`}
              </p>
            )}
          </div>
          <footer className="agent-create-footer">
            <p className="muted">
              Saves this Agent only. Nothing runs until you send a message or assign work.
            </p>
            <div className="actions">
              <button type="button" disabled={busy} onClick={() => dialog.current?.requestClose()}>
                Cancel
              </button>
              <button
                type="submit"
                className="primary"
                disabled={busy || Boolean(blocked) || limitReached}
              >
                <Plus size={14} aria-hidden="true" />
                {busy ? 'Creating...' : 'Create Agent'}
              </button>
            </div>
          </footer>
        </form>
      </ProviderModelsContext.Provider>
    </dialog>
  )
}
