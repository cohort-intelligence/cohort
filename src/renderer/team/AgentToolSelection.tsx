import { useState } from 'react'
import type { TeamDefinition, TeamMember } from '../../shared/contracts'
import {
  BUILTIN_PROVIDERS,
  defaultToolSettings,
  type BuiltinProvider,
  type ToolCatalogEntry,
} from '../../shared/tool-settings'

const BUILTIN_LABELS: Record<BuiltinProvider, string> = {
  filesystem: 'Files',
  fetch: 'Fetch',
  git: 'Git',
  github: 'GitHub',
  shell: 'Shell',
}

interface Props {
  team: TeamDefinition
  member: TeamMember
  catalog: ToolCatalogEntry[]
  change(member: TeamMember): void
  compact?: boolean
}

export function AgentToolSelection({ team, member, catalog, change, compact = false }: Props) {
  const defaults = team.tools ?? defaultToolSettings()
  const selection = member.tools ?? {}
  const entries = new Map(catalog.map((entry) => [entry.id, entry]))
  for (const id of selection.disabled ?? [])
    if (!entries.has(id))
      entries.set(id, { id, name: id, provider: 'Configured tool', defaultPermission: 'ask' })
  const individualTools = [...entries.values()].filter((entry) => !compact || !entry.mcpPluginId)
  const enabledBuiltins = BUILTIN_PROVIDERS.filter(
    (id) =>
      defaults.builtins.includes(id) && (selection.builtins ?? defaults.builtins).includes(id),
  ).length
  const builtinControls = BUILTIN_PROVIDERS.map((id) => (
    <label className={`checkbox${compact ? ' agent-builtin-chip' : ''}`} key={id}>
      <input
        type="checkbox"
        name="builtins"
        value={id}
        aria-label={`Use ${id} tools`}
        disabled={!defaults.builtins.includes(id)}
        checked={
          defaults.builtins.includes(id) && (selection.builtins ?? defaults.builtins).includes(id)
        }
        onChange={(event) => {
          const builtins = selection.builtins ?? defaults.builtins
          const next = event.target.checked
            ? [...builtins, id]
            : builtins.filter((item) => item !== id)
          change({
            ...member,
            tools: {
              ...selection,
              builtins:
                member.settingsMode !== 'explicit' &&
                next.length === defaults.builtins.length &&
                defaults.builtins.every((item) => next.includes(item))
                  ? undefined
                  : next,
            },
          })
        }}
      />
      <span>{BUILTIN_LABELS[id]}</span>
      {!compact && (defaults.builtins.includes(id) ? '' : ' / disabled in Team')}
    </label>
  ))
  return (
    <section className={compact ? 'agent-builtin-tools' : undefined} aria-label="Agent Tools">
      {compact ? (
        <div className="agent-builtin-tools-header">
          <span className="agent-section-heading">Built-in tools</span>
          <span className="muted agent-builtin-count" aria-hidden="true">
            {enabledBuiltins}/{BUILTIN_PROVIDERS.length}
          </span>
        </div>
      ) : (
        <h3>Tools</h3>
      )}
      {compact ? <div className="agent-builtin-grid">{builtinControls}</div> : builtinControls}
      {(!compact || individualTools.length > 0) && (
        <details>
          <summary>Individual tools</summary>
          {individualTools.length === 0 && (
            <p className="muted">Tools appear after their first discovery.</p>
          )}
          {[...new Set(individualTools.map((entry) => entry.provider))].sort().map((provider) => (
            <div className="agent-tool-group" key={provider}>
              <span className="muted">{provider}</span>
              <AgentToolRows
                team={team}
                member={member}
                catalog={individualTools.filter((entry) => entry.provider === provider)}
                change={change}
                compact={compact}
              />
            </div>
          ))}
        </details>
      )}
      {!compact && (
        <p className="muted capability-note">
          Selecting a tool does not grant execution permission.
        </p>
      )}
    </section>
  )
}

export function AgentMcpToolGroup({
  name,
  catalog,
  ...options
}: Omit<Props, 'compact'> & {
  name: string
}) {
  const [expanded, setExpanded] = useState(false)
  const label = `${catalog.length} ${catalog.length === 1 ? 'tool' : 'tools'}`
  return (
    <details
      className="agent-mcp-tool-details"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary aria-label={`${name}: ${label}`}>{label}</summary>
      {expanded && <AgentToolRows {...options} catalog={catalog} compact />}
    </details>
  )
}

function AgentToolRows({ team, member, catalog, change, compact }: Props) {
  const permissions = (team.tools ?? defaultToolSettings()).permissions
  const selection = member.tools ?? {}
  const disabled = new Set(selection.disabled ?? [])
  return [...catalog]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((entry) => {
      const denied = (permissions[entry.id] ?? entry.defaultPermission) === 'deny'
      return (
        <label className="checkbox" key={entry.id}>
          <input
            type="checkbox"
            name="tools"
            value={entry.id}
            aria-label={`Use tool ${entry.id}`}
            checked={!denied && !disabled.has(entry.id)}
            disabled={denied}
            onChange={(event) => {
              const next = new Set(disabled)
              if (event.target.checked) next.delete(entry.id)
              else next.add(entry.id)
              change({ ...member, tools: { ...selection, disabled: [...next] } })
            }}
          />
          {entry.id.slice(entry.id.lastIndexOf('/') + 1)}
          {!compact && denied && ' / denied in Team'}
        </label>
      )
    })
}
