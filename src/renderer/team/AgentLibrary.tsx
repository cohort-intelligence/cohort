import { useId, useRef, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import {
  errorMessage,
  type TeamDefinition,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { agentTemplateSchema, type AgentTemplate } from '../../shared/agent-library'
import { effectivePluginIds } from '../../shared/agent-settings'
import { COMMAND } from '../../shared/command-types'
import { TEAM_LIMITS } from '../../shared/team-values'
import { useNativeDialog } from '../components/useNativeDialog'
import { useAsyncAction } from '../components/useAsyncAction'
import { samePluginDefinition } from '../plugins/plugin-import-target'
import { CapabilityPicker } from './AgentCapabilityPicker'
import { FrontendDemoDialog } from './FrontendDemoDialog'
import './agent-library.css'

interface LibraryProps {
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
}

type Reference = AgentTemplate['plugins'][number]
function reference({ id, name, type }: Reference): Reference {
  return { id, name, type }
}

function blankTemplate(): AgentTemplate {
  return {
    id: crypto.randomUUID(),
    revision: 0,
    name: '',
    description: '',
    prompt: '',
    plugins: [],
  }
}

export function templateFromMember(team: TeamDefinition, member: TeamMember): AgentTemplate {
  const ids = effectivePluginIds(team, member)
  return {
    ...blankTemplate(),
    name: member.name,
    prompt: member.prompt,
    plugins: team.plugins.filter((plugin) => ids.has(plugin.id)).map(reference),
  }
}

function issue(ref: Reference, snapshot: WorkspaceSnapshot, team?: TeamDefinition) {
  const global = snapshot.settings?.global.plugins.find(
    (entry) => entry.plugin.id === ref.id,
  )?.plugin
  const local = team?.plugins.find((plugin) => plugin.id === ref.id)
  if (!global || global.type !== ref.type) return 'Missing from global library'
  if (local && !samePluginDefinition(local, global)) return 'Different Team definition'
  if (!global.enabled || local?.enabled === false) return 'Disabled'
  const check = snapshot.pluginChecks?.find((item) => item.id === ref.id)
  if (check && check.status !== 'ready' && check.status !== 'unchecked')
    return check.message || 'Needs configuration'
  return null
}

function TemplateList({
  snapshot,
  actions,
  team,
}: {
  snapshot: WorkspaceSnapshot
  actions(template: AgentTemplate, skipped: string[]): ReactNode
  team?: TeamDefinition
}) {
  const [search, setSearch] = useState('')
  const templates = snapshot.settings?.global.agentTemplates ?? []
  const query = search.trim().toLowerCase()
  const matches = templates.filter((t) =>
    `${t.name} ${t.description}`.toLowerCase().includes(query),
  )
  return (
    <div className="template-list">
      <input
        type="search"
        aria-label="Search Agent templates"
        placeholder="Search by name or description"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {matches.length === 0 && (
        <p className="muted">
          {templates.length
            ? 'No matching templates.'
            : 'Create a template here or save a teammate from Project Team.'}
        </p>
      )}
      {matches.map((template) => {
        const skipped = template.plugins.flatMap((ref) => {
          const reason = issue(ref, snapshot, team)
          return reason ? [`${ref.name}: ${reason}`] : []
        })
        return (
          <div className="template-row" key={template.id}>
            <div className="template-summary">
              <strong>{template.name}</strong>
              <small className="muted">
                {template.plugins.length
                  ? `${template.plugins.length - skipped.length} of ${template.plugins.length} capabilities available`
                  : 'No Skills or MCP'}
              </small>
              {template.description && <span>{template.description}</span>}
              {skipped.map((text) => (
                <small key={text} className="warning">
                  {text}
                </small>
              ))}
            </div>
            <div className="actions">{actions(template, skipped)}</div>
          </div>
        )
      })}
    </div>
  )
}

export function AgentLibrary(props: LibraryProps) {
  const [demo, setDemo] = useState(false)
  const [editing, setEditing] = useState<{ template: AgentTemplate; remove?: boolean }>()
  return (
    <section aria-label="Agent Library">
      <div className="template-row">
        <h2>Agent Library</h2>
        <div className="actions">
          <button onClick={() => setDemo(true)}>Frontend demo</button>
          <button onClick={() => setEditing({ template: blankTemplate() })}>
            <Plus size={14} /> New template
          </button>
        </div>
      </div>
      {demo && <FrontendDemoDialog {...props} close={() => setDemo(false)} />}
      <p className="muted">
        Templates create independent teammates. Changes here won’t affect existing Agents.
      </p>
      <TemplateList
        snapshot={props.snapshot}
        actions={(template) => (
          <>
            <button onClick={() => setEditing({ template })}>Edit</button>
            <button
              onClick={() =>
                setEditing({
                  template: {
                    ...template,
                    id: crypto.randomUUID(),
                    revision: 0,
                    name: `${template.name.slice(0, TEAM_LIMITS.memberName - 5)} copy`,
                  },
                })
              }
            >
              Duplicate
            </button>
            <button className="danger" onClick={() => setEditing({ template, remove: true })}>
              Delete
            </button>
          </>
        )}
      />
      {editing && (
        <TemplateEditor
          {...props}
          initial={() => editing.template}
          remove={editing.remove}
          close={() => setEditing(undefined)}
        />
      )}
    </section>
  )
}

export function TemplateEditor({
  snapshot,
  updateSnapshot,
  initial,
  remove,
  close,
}: LibraryProps & { initial(): AgentTemplate; remove?: boolean; close(): void }) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState('')
  const name = useRef<HTMLInputElement>(null)
  const dialog = useNativeDialog(name)
  const id = useId()
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(''),
    onError: (err) => setError(errorMessage(err)),
  })
  const submit = () =>
    execute(async () => {
      const result = agentTemplateSchema.safeParse(draft)
      if (!result.success)
        throw new Error(
          result.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('\n'),
        )
      updateSnapshot(
        await window.cohort.command(
          remove
            ? { type: COMMAND.deleteAgentTemplate, id: draft.id, revision: draft.revision }
            : { type: COMMAND.saveAgentTemplate, template: result.data },
        ),
      )
      close()
    })
  const entries = new Map(
    snapshot.settings?.global.plugins.map(({ plugin }) => [plugin.id, plugin]),
  )
  const checks = new Map(snapshot.pluginChecks?.map((check) => [check.id, check]))
  const choices = new Map([...entries].map(([id, plugin]) => [id, reference(plugin)]))
  for (const ref of draft.plugins) choices.set(ref.id, ref)
  const rows = [...choices.values()].map((plugin) => {
    const entry = entries.get(plugin.id)
    const check = checks.get(plugin.id)
    const missing = !entry || entry.type !== plugin.type
    const unavailable = missing
      ? 'Missing from global library'
      : !entry.enabled
        ? 'Disabled'
        : plugin.type === 'skill' &&
            check &&
            check.status !== 'ready' &&
            check.status !== 'unchecked'
          ? check.message || 'Missing dependency'
          : null
    return {
      plugin,
      source: missing ? 'Saved reference' : 'Global library',
      unavailable,
      status:
        unavailable ??
        (check && check.status !== 'ready' && check.status !== 'unchecked'
          ? check.message || 'Needs configuration'
          : null),
    }
  })
  const clear = (ids: string[]) => {
    const removed = new Set(ids)
    setDraft({ ...draft, plugins: draft.plugins.filter((item) => !removed.has(item.id)) })
  }
  const add = (refs: Reference[]) => setDraft({ ...draft, plugins: [...draft.plugins, ...refs] })
  return (
    <dialog
      ref={dialog}
      className="modal agent-create-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      onClose={close}
    >
      <form
        aria-labelledby={id}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <header className="agent-create-header">
          <h2 id={id}>
            {remove
              ? 'Delete template'
              : draft.revision
                ? 'Edit template'
                : 'Save to Agent Library'}
          </h2>
        </header>
        <div className="agent-create-body">
          {remove ? (
            <p>Delete “{draft.name}” from the library? Existing Agents will not change.</p>
          ) : (
            <fieldset disabled={busy} className="agent-card-fields">
              <label className="field">
                Name (required)
                <input
                  ref={name}
                  required
                  maxLength={TEAM_LIMITS.memberName}
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </label>
              <label className="field">
                When to use
                <input
                  maxLength={2000}
                  value={draft.description}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </label>
              <label className="field">
                Instructions (required)
                <textarea
                  rows={5}
                  required
                  maxLength={TEAM_LIMITS.prompt}
                  value={draft.prompt}
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                />
              </label>
              <p className="muted">
                Remove secrets and project-specific details. Models and permissions come from the
                destination project.
              </p>
              <CapabilityPicker
                rows={rows}
                name={draft.name || 'this template'}
                assigned={new Set(draft.plugins.map((item) => item.id))}
                saveLabel="Save template"
                selectAll={add}
                clearAll={clear}
                toggle={(id, checked) => (checked ? add([choices.get(id)!]) : clear([id]))}
              />
            </fieldset>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="agent-create-footer">
          <div className="actions">
            <button type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button className={remove ? 'danger' : 'primary'} disabled={busy} type="submit">
              {remove ? 'Delete template' : 'Save template'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}

export function AgentTemplatePicker({
  snapshot,
  team,
  member,
  choose,
  manage,
  close,
}: {
  snapshot: WorkspaceSnapshot
  team: TeamDefinition
  member: TeamMember
  choose(member: TeamMember, skipped: string[]): void
  manage(): void
  close(): void
}) {
  const dialog = useNativeDialog()
  const id = useId()
  return (
    <dialog
      ref={dialog}
      className="modal agent-create-dialog team-drawer"
      aria-labelledby={id}
      onClose={close}
    >
      <header className="agent-create-header">
        <h2 id={id}>From Agent Library</h2>
      </header>
      <div className="agent-create-body">
        <TemplateList
          snapshot={snapshot}
          team={team}
          actions={(template, skipped) => (
            <button
              onClick={() =>
                choose(
                  {
                    ...member,
                    name: template.name,
                    prompt: template.prompt,
                    plugins: template.plugins
                      .filter((ref) => !issue(ref, snapshot, team))
                      .map((ref) => ref.id),
                  },
                  skipped,
                )
              }
            >
              {skipped.length ? 'Skip unavailable and continue' : 'Use template'}
            </button>
          )}
        />
      </div>
      <footer className="agent-create-footer">
        <div className="actions">
          <button onClick={manage}>Manage library</button>
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={() => choose(member, [])}>
            Create blank agent
          </button>
        </div>
      </footer>
    </dialog>
  )
}
