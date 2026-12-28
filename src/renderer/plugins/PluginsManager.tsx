import { useState } from 'react'
import { Download, Plus, Puzzle, RefreshCw, Trash2, Wrench } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import {
  pluginEnvironmentNames,
  pluginVersionLabel,
  type McpPlugin,
  type PluginCheck,
  type PluginLibraryEntry,
} from '../../shared/plugin-library'
import { canUpdatePlugin } from '../../shared/plugin-updates'
import { workspaceContexts } from '../../shared/personal'
import { projectDirectory } from '../../shared/project-workspace'
import { usePluginLibrary } from './PluginLibraryContext'
import { PluginCredentialsFields } from './PluginCredentialsFields'
import { useAsyncAction } from '../components/useAsyncAction'
import { pluginError } from './plugin-errors'
import './plugins.css'

interface Props {
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  busyChanged(busy: boolean): void
}
const statusLabels: Record<PluginCheck['status'], string> = {
  ready: 'Ready',
  unchecked: 'Not checked',
  'configuration-required': 'Needs configuration',
  'missing-dependency': 'Missing dependency',
  'connection-failed': 'Check failed',
}

function shortLocalPath(location: string, roots: readonly (string | undefined)[]): string {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(location)
  const normalize = (path: string) =>
    (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
  const key = (path: string) => (windows ? path.toLowerCase() : path)
  const path = normalize(location)
  const pathKey = key(path)
  for (const root of roots) {
    if (!root) continue
    const base = normalize(root)
    const baseKey = key(base)
    if (pathKey === baseKey) return '.'
    if (pathKey.startsWith(`${baseKey}/`)) return location.slice(base.length + 1, path.length)
  }
  return path.slice(path.lastIndexOf('/') + 1) || location
}

function sourceLabel(
  source: PluginLibraryEntry['source'],
  roots: readonly (string | undefined)[],
): string {
  if (source.type === 'github')
    return [source.location.replace(/^https:\/\/github\.com\//, ''), source.subdirectory]
      .filter(Boolean)
      .join('/')
  if (/^https?:\/\//i.test(source.location)) return source.location.replace(/^https?:\/\//i, '')
  const project = source.importedFrom?.project
  return shortLocalPath(source.location, [project?.root, project?.directory, ...roots])
}

function focusEditor(element: HTMLFieldSetElement | null) {
  element?.querySelector('input')?.focus()
}

export function PluginsManager({ snapshot, updateSnapshot, busyChanged }: Props) {
  const actions = usePluginLibrary()
  const [filter, setFilter] = useState<'all' | 'skill' | 'mcp'>('all')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [editingBase, setEditingBase] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [clear, setClear] = useState<string[]>([])
  const configure = (plugin: McpPlugin) => {
    setFilter((current) => (current === 'skill' ? 'mcp' : current))
    setEditing(plugin.id)
    setEditingBase(JSON.stringify(plugin))
    setValues({})
    setClear([])
    setError(null)
  }
  const entries = snapshot.settings?.global.plugins ?? []
  const dataRoot = snapshot.settings?.globalPath.replace(/[\\/][^\\/]+$/, '')
  const sourceRoots = [
    ...snapshot.projects.flatMap((project) => [project.path, projectDirectory(project)]),
    dataRoot,
  ]
  const { busy, execute } = useAsyncAction({
    busyChanged,
    onStart: () => {
      setError(null)
      setNotice(null)
    },
    onError: (failure) => setError(pluginError(failure, [values])),
  })
  const visibleEntries = entries.filter((entry) => filter === 'all' || entry.plugin.type === filter)
  return (
    <section className="plugins-manager" aria-labelledby="plugins-title">
      <header className="section-heading">
        <div>
          <span className="eyebrow">Global library</span>
          <h2 id="plugins-title">Plugins</h2>
        </div>
        <div className="actions">
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              actions.importFromTools(undefined, { configure: editing ? undefined : configure })
            }
          >
            <Download size={14} aria-hidden="true" /> Import from tools
          </button>
          <button disabled={busy} onClick={() => actions.add('skill')}>
            <Plus size={14} aria-hidden="true" /> Add Skill
          </button>
          <button
            disabled={busy}
            onClick={() =>
              actions.add('mcp', undefined, { configure: editing ? undefined : configure })
            }
          >
            <Plus size={14} aria-hidden="true" /> Add tools
          </button>
          <button
            disabled={busy || !entries.some(canUpdatePlugin)}
            onClick={(event) => actions.update(undefined, event.currentTarget)}
          >
            <RefreshCw size={14} aria-hidden="true" /> Update all
          </button>
        </div>
      </header>
      <p className="muted plugin-library-scope">
        Add, check and update Skills or MCP services here. Choose what to use in each Agent's
        settings.
      </p>
      <label className="plugin-filter">
        Show
        <select
          aria-label="Plugin type"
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
          <option value="all">All Plugins</option>
          <option value="skill">Skills</option>
          <option value="mcp">Tool services</option>
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="draft-status" role="status">
          {notice}
        </p>
      )}
      {visibleEntries.length === 0 && (
        <div className="plugins-empty">
          <Puzzle size={28} aria-hidden="true" />
          <h3>
            {entries.length === 0
              ? 'No Plugins.'
              : filter === 'skill'
                ? 'No Skills imported.'
                : 'No tool services configured.'}
          </h3>
          <p className="muted">
            Import existing Skills and MCP configs from your local tools, or add a Skill folder or
            GitHub URL.
          </p>
        </div>
      )}
      <div className="plugin-library-list">
        {visibleEntries.map((entry) => {
          const { plugin, source } = entry
          const stale = editing === plugin.id && editingBase !== JSON.stringify(plugin)
          const result = snapshot.pluginChecks?.find((check) => check.id === plugin.id)
          const skillReady = plugin.type === 'skill' && (!result || result.status === 'ready')
          const statusText =
            plugin.type === 'skill' && !result
              ? 'Imported'
              : statusLabels[result?.status ?? 'unchecked']
          const referenced = workspaceContexts(snapshot).some((project) =>
            project.team.plugins.some((item) => item.id === plugin.id),
          )
          const updateable = canUpdatePlugin(entry)
          const type =
            plugin.type === 'skill'
              ? 'Skill'
              : plugin.transport === 'http'
                ? 'MCP / HTTP'
                : 'MCP / Local'
          const origins = source.importedFrom
            ? [...new Set(source.importedFrom.origins.map((origin) => origin.label))]
            : [
                source.type === 'github'
                  ? 'GitHub'
                  : source.type === 'manual'
                    ? 'Manual setup'
                    : plugin.type === 'skill'
                      ? 'Local folder'
                      : 'Config import',
              ]
          const toolCount = result?.tools.length ?? 0
          return (
            <article className="plugin-library-card" key={plugin.id} aria-label={plugin.name}>
              <div className="plugin-library-row">
                <header className="plugin-library-identity">
                  <div className="plugin-library-heading">
                    {plugin.type === 'skill' ? (
                      <Puzzle size={16} aria-hidden="true" />
                    ) : (
                      <Wrench size={16} aria-hidden="true" />
                    )}
                    <h3>{plugin.name}</h3>
                    <span
                      className={`plugin-status ${result?.status === 'ready' || skillReady ? 'ready' : ''}`}
                      role="status"
                    >
                      {statusText}
                    </span>
                  </div>
                  <div className="plugin-library-meta">
                    <span className="plugin-library-tag">{type}</span>
                    {origins.map((origin) => (
                      <span className="plugin-library-tag" key={origin}>
                        {origin}
                      </span>
                    ))}
                    <span className="plugin-library-tag">
                      Version <code title={source.revision}>{pluginVersionLabel(entry)}</code>
                    </span>
                    <code className="muted truncate plugin-library-path" title={source.location}>
                      <bdi dir="ltr">{sourceLabel(source, sourceRoots)}</bdi>
                    </code>
                  </div>
                </header>
                <div className="plugin-library-actions">
                  <button
                    type="button"
                    aria-label={`Update ${plugin.name}`}
                    disabled={busy || !updateable}
                    title={
                      updateable
                        ? undefined
                        : 'No update source. Local package upgrades are not run.'
                    }
                    onClick={(event) => actions.update(plugin.id, event.currentTarget)}
                  >
                    Update
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void execute(async () => {
                        await window.cohort.checkPlugin({ plugin })
                      })
                    }
                  >
                    {plugin.type === 'skill'
                      ? 'Check files'
                      : plugin.transport === 'http'
                        ? 'Connect and check'
                        : 'Start and check'}
                  </button>
                  {plugin.type === 'mcp' && pluginEnvironmentNames(plugin).length > 0 && (
                    <button disabled={busy} onClick={() => configure(plugin)}>
                      Configure credentials
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={`Remove ${plugin.name} from library`}
                    disabled={busy || referenced}
                    title={
                      referenced
                        ? 'Remove this Plugin from its Team definitions first'
                        : 'Remove from library'
                    }
                    onClick={() => setRemoving(plugin.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {result && result.status !== 'ready' && (
                <p className="warning plugin-library-feedback" role="status">
                  {result.message}
                </p>
              )}
              {plugin.type === 'mcp' && plugin.transport === 'stdio' && (
                <p className="muted plugin-library-feedback">
                  Start and check executes{' '}
                  <code>{JSON.stringify([plugin.command, ...plugin.args])}</code> on this device;
                  tools are not called.
                </p>
              )}
              {plugin.type === 'mcp' && result?.status === 'ready' && (
                <span role="status" className="muted plugin-check-success">
                  Connected · No tools called
                </span>
              )}
              <details className="plugin-library-details">
                <summary>
                  Details{toolCount > 0 && ` (${toolCount} ${toolCount === 1 ? 'tool' : 'tools'})`}
                </summary>
                <div className="muted plugin-library-detail-body">
                  <p>
                    Source: <code>{source.location}</code>
                  </p>
                  {source.subdirectory && (
                    <p>
                      Folder: <code>{source.subdirectory}</code>
                    </p>
                  )}
                  {plugin.type === 'skill' && (
                    <p>
                      Installed files:{' '}
                      <code title={plugin.directory}>
                        {shortLocalPath(plugin.directory, [dataRoot])}
                      </code>
                    </p>
                  )}
                  {plugin.type === 'mcp' && plugin.cwd && (
                    <p>
                      Working directory: <code>{plugin.cwd}</code>
                    </p>
                  )}
                  {result?.status === 'ready' && <p>{result.message}</p>}
                  {result && toolCount > 0 && (
                    <ul>
                      {result.tools.map((tool) => (
                        <li key={tool.id}>
                          <strong>{tool.name}</strong> {tool.description}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
              {editing === plugin.id && plugin.type === 'mcp' && (
                <fieldset
                  ref={focusEditor}
                  className="plugin-form plugin-credential-editor"
                  disabled={busy}
                >
                  {stale && (
                    <p className="error" role="alert">
                      This connection changed elsewhere. Cancel this draft and reopen its credential
                      editor before saving.
                    </p>
                  )}
                  <PluginCredentialsFields
                    plugin={plugin}
                    values={values}
                    saved={snapshot.pluginCredentialNames?.[plugin.id]}
                    clear={clear}
                    change={setValues}
                    changeClear={setClear}
                  />
                  <div className="actions">
                    <button
                      onClick={() => {
                        setEditing(null)
                        setValues({})
                        setClear([])
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      className="primary"
                      disabled={stale || (!Object.keys(values).length && !clear.length)}
                      onClick={() =>
                        void execute(async () => {
                          updateSnapshot(
                            await window.cohort.command({
                              type: COMMAND.savePluginCredentials,
                              id: plugin.id,
                              expected: plugin,
                              credentials: values,
                              clear,
                            }),
                          )
                          setEditing(null)
                          setValues({})
                          setClear([])
                          setNotice(
                            'Credentials saved securely. Check the connection again; changes apply to the next invocation.',
                          )
                        })
                      }
                    >
                      Save credentials
                    </button>
                  </div>
                </fieldset>
              )}
              {removing === plugin.id && (
                <div className="plugin-remove-confirm">
                  <p>
                    Remove {plugin.name}? Its imported files and saved credentials will be deleted.
                    The original source stays untouched.
                  </p>
                  <div className="actions">
                    <button autoFocus disabled={busy} onClick={() => setRemoving(null)}>
                      Keep Plugin
                    </button>
                    <button
                      disabled={busy || referenced}
                      onClick={() =>
                        void execute(async () => {
                          updateSnapshot(
                            await window.cohort.command({
                              type: COMMAND.removeLibraryPlugin,
                              id: plugin.id,
                            }),
                          )
                          setRemoving(null)
                          setNotice(`${plugin.name} removed from the library.`)
                        })
                      }
                    >
                      Remove Plugin
                    </button>
                  </div>
                </div>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
