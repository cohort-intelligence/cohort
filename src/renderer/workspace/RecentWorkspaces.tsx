import { useEffect, useId, useRef, useState } from 'react'
import { FolderOpen, Search, X } from 'lucide-react'
import type { RecentWorkspace } from '../../shared/contracts'
import './recent-workspaces.css'

export interface RecentWorkspaceActions {
  openProject(): void
  openRecent(id: string): Promise<boolean>
  removeRecent(id: string): Promise<boolean>
}

interface Props extends RecentWorkspaceActions {
  recent: RecentWorkspace[]
  pending: boolean
  active: boolean
  activePath?: string
}

export function RecentWorkspaces({
  recent,
  pending,
  active,
  activePath,
  openProject,
  openRecent,
  removeRecent,
}: Props) {
  const id = useId()
  const region = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const disabled = pending || Boolean(busy)
  const filter = query.trim().toLowerCase()
  const entries = [...recent]
    .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
    .filter((item) => `${item.name}\n${item.path}`.toLowerCase().includes(filter))
  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      if (search.current?.checkVisibility()) search.current.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [active])
  return (
    <section
      ref={region}
      className="recent-workspaces"
      aria-label="Recent workspaces"
      data-inactive={!active || undefined}
      inert={!active}
      aria-hidden={!active || undefined}
    >
      <div className="recent-workspaces-inner">
        <div className="recent-workspaces-heading">
          <h1>Recent projects</h1>
          <button className="primary" disabled={disabled} onClick={openProject}>
            <FolderOpen size={16} aria-hidden="true" />
            Open folder...
          </button>
        </div>
        <search aria-label="Recent projects">
          <label htmlFor={`${id}-search`}>Search projects</label>
          <div className="project-search-field">
            <Search size={16} aria-hidden="true" />
            <input
              ref={search}
              id={`${id}-search`}
              type="search"
              autoComplete="off"
              placeholder="Name or path"
              value={query}
              disabled={disabled}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </search>
        <p className="project-search-status" role="status">
          {filter ? `${entries.length} matching project${entries.length === 1 ? '' : 's'}` : ''}
        </p>
        {entries.length ? (
          <ul>
            {entries.map((item, index) => (
              <li key={item.id}>
                <button
                  className="recent-workspace"
                  title={item.path}
                  aria-describedby={`${id}-${item.id}-meta ${id}-${item.id}-path`}
                  aria-label={`Open ${item.name}${item.worktree ? ' worktree' : ''}`}
                  aria-current={activePath === item.path ? 'page' : undefined}
                  aria-busy={busy === item.id}
                  disabled={disabled}
                  onClick={() => {
                    setBusy(item.id)
                    void openRecent(item.id).finally(() => setBusy(null))
                  }}
                >
                  <FolderOpen size={17} aria-hidden="true" />
                  <span className="recent-workspace-details">
                    <span className="recent-workspace-name">
                      <strong>{item.name}</strong>
                      <span id={`${id}-${item.id}-meta`} className="recent-workspace-meta">
                        <span className="badge">
                          {item.worktree ? 'Worktree' : item.branch ? 'Local' : 'Folder'}
                        </span>
                        {item.branch && (
                          <span
                            className="recent-workspace-branch"
                            title={`Last opened on ${item.branch}`}
                          >
                            {item.branch}
                          </span>
                        )}
                      </span>
                    </span>
                    <span id={`${id}-${item.id}-path`} className="recent-workspace-path">
                      {item.path}
                    </span>
                  </span>
                </button>
                <button
                  className="icon-button recent-workspace-remove"
                  aria-label={`Remove ${item.name} from recent workspaces`}
                  title="Remove from recent workspaces"
                  disabled={disabled}
                  onClick={(event) => {
                    const button = event.currentTarget
                    const restoreFocus = document.activeElement === button
                    setBusy(item.id)
                    void removeRecent(item.id)
                      .then((success) => {
                        if (restoreFocus)
                          requestAnimationFrame(() => {
                            if (document.activeElement !== document.body) return
                            const entries =
                              region.current?.querySelectorAll<HTMLButtonElement>(
                                '.recent-workspace',
                              )
                            const next = success
                              ? (entries?.[Math.min(index, entries.length - 1)] ??
                                region.current?.querySelector<HTMLButtonElement>('button'))
                              : button
                            if (next?.isConnected) next.focus({ preventScroll: true })
                          })
                      })
                      .finally(() => setBusy(null))
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="recent-workspaces-empty">
            {recent.length
              ? 'No matching projects. Try another name or path.'
              : 'No recent folders. Open any folder to get started.'}
            {filter && (
              <button
                className="text-link"
                onClick={() => {
                  setQuery('')
                  search.current?.focus()
                }}
              >
                Clear search
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  )
}
