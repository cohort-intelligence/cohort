import { useId, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { Plugin, TeamDefinition, TeamMember } from '../../shared/contracts'
import { effectivePluginIds } from '../../shared/agent-settings'
import type { McpPlugin, PluginCheck } from '../../shared/plugin-library'
import { canUpdatePlugin } from '../../shared/plugin-updates'
import { usePluginLibrary } from '../plugins/PluginLibraryContext'
import { samePluginDefinition, type CapabilityDraftSave } from '../plugins/plugin-import-target'

const statusLabels: Record<PluginCheck['status'], string> = {
  ready: 'Ready',
  unchecked: 'Not checked',
  'configuration-required': 'Needs configuration',
  'missing-dependency': 'Missing dependency',
  'connection-failed': 'Check failed',
}

interface Props {
  team: TeamDefinition
  member: TeamMember
  toggle(id: string, selected: boolean): void
  selectAll?(plugins: Plugin[]): void
  type?: 'skill' | 'mcp'
  saveLabel?: CapabilityDraftSave
  quick?: {
    pendingMember: TeamMember | null
    showAll?: boolean
    personal?: boolean
    renderServiceTools?(plugin: McpPlugin): ReactNode
  }
}

export function AgentCapabilityPicker({
  team,
  member,
  toggle,
  selectAll,
  type,
  saveLabel,
  quick,
}: Props) {
  const library = usePluginLibrary()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'skill' | 'mcp'>('all')
  const id = useId()
  const saved = effectivePluginIds(team, member)
  const assigned = quick?.pendingMember ? effectivePluginIds(team, quick.pendingMember) : saved
  const teamIds = new Set(team.plugins.map((plugin) => plugin.id))
  const entries = new Map(library.entries?.map((entry) => [entry.plugin.id, entry]))
  const checks = new Map(library.checks?.map((check) => [check.id, check]))
  const plugins = [
    ...team.plugins,
    ...[...entries.values()]
      .filter((entry) => !teamIds.has(entry.plugin.id))
      .map((entry) => entry.plugin),
  ]
  const pluginIds = new Set(plugins.map((plugin) => plugin.id))
  const label = type === 'skill' ? 'Skills' : type === 'mcp' ? 'MCP services' : 'Skills and MCP'
  const selectedCount = type
    ? plugins.filter((plugin) => plugin.type === type && assigned.has(plugin.id)).length
    : assigned.size
  const text = query.trim().toLowerCase()
  const assignedOnly = Boolean(quick && !quick.showAll && !text)
  // Show pending additions without moving saved rows during an automatic removal.
  const listed = assignedOnly && assigned !== saved ? new Set([...saved, ...assigned]) : assigned
  // Enabling a library capability adds it to the Team; that must not move its row.
  const matching = plugins
    .filter(
      (plugin) =>
        (!type || plugin.type === type) &&
        (filter === 'all' || plugin.type === filter) &&
        plugin.name.toLowerCase().includes(text),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((plugin) => {
      const entry = entries.get(plugin.id)
      const result = checks.get(plugin.id)
      const conflict =
        entry && teamIds.has(plugin.id) && !samePluginDefinition(plugin, entry.plugin)
      const selected = assigned.has(plugin.id)
      const unavailable =
        !plugin.enabled || (entry && !entry.plugin.enabled)
          ? 'Disabled. Review this capability in the global library or Team settings.'
          : conflict
            ? 'Team and library definitions differ. Review this capability in Team settings.'
            : plugin.type === 'skill' &&
                result &&
                result.status !== 'ready' &&
                result.status !== 'unchecked'
              ? result.message
              : null
      return {
        plugin,
        selected,
        unavailable,
        updateable: Boolean(
          quick && plugin.type === 'skill' && entry && !conflict && canUpdatePlugin(entry),
        ),
        source: entry && !conflict ? 'Global library' : 'Team definition',
        status:
          unavailable ??
          (result ? statusLabels[result.status] : plugin.type === 'mcp' ? 'Not checked' : null),
      }
    })
  const visible = assignedOnly ? matching.filter(({ plugin }) => listed.has(plugin.id)) : matching
  const missing = [...listed].filter((id) => !pluginIds.has(id) && id.toLowerCase().includes(text))
  const candidates = matching
    .filter(({ selected, unavailable }) => !selected && !unavailable)
    .map(({ plugin }) => plugin)
  const scope = (
    <p className="muted agent-capability-scope" id={`${id}-scope`}>
      <strong role="status">{selectedCount} selected</strong>
      {quick ? null : (
        <>
          {' '}
          for {member.name.trim() || 'this Agent'}.{saveLabel && ` Choose ${saveLabel} to apply.`}
        </>
      )}
    </p>
  )
  const bulkButton = selectAll && (
    <button
      type="button"
      className="text-link agent-capability-select-all"
      aria-controls={`${id}-choices`}
      aria-description={
        quick
          ? quick.personal
            ? 'Includes eligible items from the global library.'
            : 'Includes eligible items from the Team and the global library.'
          : undefined
      }
      aria-disabled={!candidates.length}
      onClick={() => {
        if (candidates.length) selectAll(candidates)
      }}
    >
      {text || filter !== 'all' ? 'Select all matching' : 'Select all'}
    </button>
  )
  const searchLabel = `Search ${type === 'skill' ? 'Skills' : type === 'mcp' ? 'tool services' : 'capabilities'}`

  return (
    <fieldset className="agent-capability-picker" aria-describedby={`${id}-scope`}>
      <legend className={quick ? 'sr-only' : undefined}>{label}</legend>
      {quick ? (
        <div className="agent-capability-header agent-capability-header-compact">
          <div className="agent-capability-heading-inline">
            {type === 'mcp' && (
              <span className="agent-section-heading" aria-hidden="true">
                {label}
              </span>
            )}
            {scope}
          </div>
          {bulkButton}
        </div>
      ) : (
        scope
      )}
      <search className="agent-capability-filters">
        {quick ? (
          <label className="agent-capability-search-box">
            <span className="sr-only">{searchLabel}</span>
            <Search size={13} aria-hidden="true" />
            <input
              name="capabilitySearch"
              type="search"
              placeholder={quick.personal ? 'Search library…' : 'Search Team and library…'}
              value={query}
              maxLength={160}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        ) : (
          <label className="field">
            {searchLabel}
            <input
              name="capabilitySearch"
              type="search"
              value={query}
              maxLength={160}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        {!type && (
          <label className="field">
            Show
            <select
              name="capabilityType"
              value={filter}
              onChange={(event) =>
                setFilter(
                  event.target.value === 'skill'
                    ? 'skill'
                    : event.target.value === 'mcp'
                      ? 'mcp'
                      : 'all',
                )
              }
            >
              <option value="all">All types</option>
              <option value="skill">Skills</option>
              <option value="mcp">MCP services</option>
            </select>
          </label>
        )}
        {!quick && bulkButton}
      </search>
      <div className="agent-capability-list" id={`${id}-choices`}>
        {!visible.length && !missing.length && (
          <p className="muted" role="status">
            {text
              ? 'No matching capabilities.'
              : assignedOnly
                ? `No ${label} selected.`
                : plugins.length
                  ? 'No capabilities of this type.'
                  : 'No capabilities yet. Add a Skill or connect an MCP service to get started.'}
          </p>
        )}
        {visible.map(({ plugin, selected, unavailable, source, status, updateable }) => (
          <div className="agent-capability-item" key={plugin.id}>
            <label className="checkbox agent-capability-option">
              <input
                type="checkbox"
                name="plugins"
                value={plugin.id}
                aria-label={`Use ${plugin.name}`}
                aria-describedby={`${id}-${encodeURIComponent(plugin.id)}`}
                checked={selected}
                disabled={Boolean(unavailable) && !selected}
                onChange={(event) => toggle(plugin.id, event.target.checked)}
              />
              <span className="agent-capability-description">
                <span>{plugin.name}</span>
                <span className="muted" id={`${id}-${encodeURIComponent(plugin.id)}`}>
                  {plugin.type === 'skill' ? 'Skill' : 'MCP'} / {source}
                  {status && ` / ${status}`}
                </span>
              </span>
            </label>
            {updateable && (
              <button
                type="button"
                className="text-link agent-capability-update"
                data-popover-return={`update:${plugin.id}`}
                aria-label={`Update ${plugin.name}`}
                onClick={(event) => library.update(plugin.id, event.currentTarget)}
              >
                Update
              </button>
            )}
            {quick &&
              !text &&
              (selected || saved.has(plugin.id)) &&
              plugin.type === 'mcp' &&
              !unavailable &&
              quick.renderServiceTools?.(plugin)}
          </div>
        ))}
        {missing.map((pluginId) => (
          <div className="agent-capability-item" key={pluginId}>
            <label className="checkbox agent-capability-option">
              <input
                type="checkbox"
                name="plugins"
                value={pluginId}
                aria-label={`Remove unavailable capability ${pluginId}`}
                aria-describedby={`${id}-${encodeURIComponent(pluginId)}`}
                checked={assigned.has(pluginId)}
                onChange={() => toggle(pluginId, false)}
              />
              <span className="agent-capability-description">
                <span>{pluginId}</span>
                <span className="muted" id={`${id}-${encodeURIComponent(pluginId)}`}>
                  No longer available. Deselect to continue.
                </span>
              </span>
            </label>
          </div>
        ))}
      </div>
      {!type && (
        <p className="muted capability-note">
          Selection does not start services or grant tool execution permission.
        </p>
      )}
    </fieldset>
  )
}
