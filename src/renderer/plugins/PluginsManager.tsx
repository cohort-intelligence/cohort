import { useId, useState } from 'react'
import { navigateTabs } from '../components/navigateTabs'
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
import { projectDirectory } from '../../shared/project-workspace'
import { usePluginLibrary } from './PluginLibraryContext'
import { PluginCredentialsFields } from './PluginCredentialsFields'
import { useAsyncAction } from '../components/useAsyncAction'
import { pluginError } from './plugin-errors'
import './plugins.css'

interface Props {
  tab: 'skill' | 'mcp'
  changeTab(tab: 'skill' | 'mcp'): void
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

export function PluginsManager({ snapshot, updateSnapshot, busyChanged, tab, changeTab }: Props) {
  const actions = usePluginLibrary()
  const id = useId()
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [editingBase, setEditingBase] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [clear, setClear] = useState<string[]>([])
  const configure = (plugin: McpPlugin) => {
    changeTab('mcp')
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
  const visibleEntries = entries.filter((entry) => entry.plugin.type === tab)
  return (
    <section className="plugins-manager" aria-labelledby="plugins-title">
      <header className="section-heading">
        <div>
          <span className="eyebrow">Global library</span>
          <h2 id="plugins-title">Skills &amp; MCP</h2>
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
          <button
            disabled={busy || !entries.some(canUpdatePlugin)}
            onClick={(event) => actions.update(undefined, event.currentTarget)}
          >
            <RefreshCw size={14} aria-hidden="true" /> Update all
          </button>
        </div>
      </header>
      <p className="muted plugin-library-scope">Choose what to use in each Agent's settings.</p>
      <div className="plugin-library-toolbar">
        <div role="tablist" aria-label="Library type" onKeyDown={navigateTabs}>
          {(['skill', 'mcp'] as const).map((kind) => (
            <button
              key={kind}
              id={`${id}-${kind}`}
              role="tab"
              aria-controls={`${id}-panel`}
              aria-selected={tab === kind}
              tabIndex={tab === kind ? 0 : -1}
              disabled={busy}
              onClick={() => {
                setRemoving(null)
                changeTab(kind)
              }}
            >
              {kind === 'skill' ? 'Skills' : 'MCP Servers'}
            </button>
          ))}
        </div>
        <button
          disabled={busy}
          onClick={() =>
            actions.add(tab, undefined, { configure: editing ? undefined : configure })
          }
        >
          <Plus size={14} aria-hidden="true" /> {tab === 'skill' ? 'Add Skill' : 'Add tools'}
        </button>
      </div>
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
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
        className="plugin-library-list"
      >
        {visibleEntries.length === 0 && (
          <div className="plugins-empty">
            {tab === 'skill' ? (
              <Puzzle size={28} aria-hidden="true" />
            ) : (
              <Wrench size={28} aria-hidden="true" />
            )}
            <h3>{tab === 'skill' ? 'No Skills imported.' : 'No MCP servers configured.'}</h3>
            <p className="muted">
              {tab === 'skill'
                ? 'Import Skills from your tools, a local folder or GitHub.'
                : 'Import an MCP configuration or add a server with Add tools.'}
            </p>
          </div>
        )}
        {visibleEntries.map((entry) => {
          const { plugin, source } = entry
          const stale = editing === plugin.id && editingBase !== JSON.stringify(plugin)
          const result = snapshot.pluginChecks?.find((check) => check.id === plugin.id)
          const skillReady = plugin.type === 'skill' && (!result || result.status === 'ready')
          const statusText = !plugin.enabled
            ? 'Disabled'
            : plugin.type === 'skill' && !result
              ? 'Imported'
              : statusLabels[result?.status ?? 'unchecked']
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
                      className={`plugin-status ${plugin.enabled && (result?.status === 'ready' || skillReady) ? 'ready' : ''}`}
                      role="status"
                    >
                      {statusText}
                    </span>
                  </div>
                  {plugin.type === 'skill' && entry.skillDescription && (
                    <span
                      className="muted truncate plugin-library-description"
                      title={entry.skillDescription}
                    >
                      {entry.skillDescription}
                    </span>
                  )}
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
                    disabled={busy || !plugin.enabled}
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
                    type="button"
                    disabled={busy}
                    aria-label={`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name} globally`}
                    onClick={() =>
                      void execute(async () => {
                        updateSnapshot(
                          await window.cohort.command({
                            type: COMMAND.setLibraryPluginEnabled,
                            id: plugin.id,
                            enabled: !plugin.enabled,
                          }),
                        )
                      })
                    }
                  >
                    {plugin.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`Remove ${plugin.name} from library`}
                    disabled={busy}
                    title="Remove from library"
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
                    Assignments in Teams, Instant and Agent templates will be removed. Calls already
                    running can finish. The original source stays untouched.
                  </p>
                  <div className="actions">
                    <button autoFocus disabled={busy} onClick={() => setRemoving(null)}>
                      Cancel
                    </button>
                    <button
                      disabled={busy}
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
                      {plugin.type === 'skill' ? 'Remove Skill' : 'Remove server'}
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
