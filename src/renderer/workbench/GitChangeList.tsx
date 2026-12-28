import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ChevronDown, ChevronRight, FileDiff, Minus, Plus, Undo2 } from 'lucide-react'
import { canDiscardGitChange, type GitChange, type GitChangeGroup } from '../../shared/git-diffs'
import type { WorkbenchGitTab } from '../../shared/workbench'
import { focusWithoutRing, useAnchoredContextMenu } from '../components/ContextMenu'
import { GitDiscardDialog } from './GitDiscardDialog'

export const groupLabels = { staged: 'Staged Changes', changes: 'Changes' } as const

export const statusLabels: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Conflict',
  T: 'Type changed',
  '?': 'Untracked',
}

type ChangeMenuTarget = { id: string; path: string | null }

export function GitChangeList({
  group,
  files,
  revision,
  discard,
  view,
  disabled,
  visible,
  scrollContainer,
  select,
  mutate,
}: {
  group: GitChangeGroup
  files: GitChange[]
  revision: string
  discard(paths: string[], revision: string): void
  view: WorkbenchGitTab
  disabled: boolean
  visible: boolean
  scrollContainer: RefObject<HTMLDivElement | null>
  select(group: GitChangeGroup, path: string | null): void
  mutate(action: 'stage' | 'unstage', paths: string[], all?: true): void
}) {
  const [expanded, setExpanded] = useState(true)
  const id = useId()
  const [pending, setPending] = useState<{ files: GitChange[]; revision: string } | null>(null)
  const [selection, setSelection] = useState<{ paths: Set<string>; anchor: string } | null>(null)
  const active = view.group === group ? view.path : null
  const selected = selection?.paths ?? new Set(active ? [active] : [])
  const selectedFiles = files.filter((file) => selected.has(file.path))
  useEffect(() => {
    if (!visible) setPending(null)
    if (!active || !visible) setSelection(null)
    else
      setSelection((previous) => {
        if (!previous || !previous.paths.has(active)) return null
        const paths = new Set(
          files.filter((file) => previous.paths.has(file.path)).map((file) => file.path),
        )
        return paths.size === previous.paths.size ? previous : { paths, anchor: active }
      })
  }, [active, visible, files])
  const choose = (path: string, toggle: boolean, range: boolean): void => {
    const anchor = selection?.anchor ?? active
    const start = files.findIndex((file) => file.path === anchor)
    if (range && anchor && start >= 0) {
      const end = files.findIndex((file) => file.path === path)
      const paths = files
        .slice(Math.min(start, end), Math.max(start, end) + 1)
        .map((file) => file.path)
      setSelection({ paths: new Set(paths), anchor })
    } else if (toggle) {
      const paths = new Set(selected)
      if (paths.delete(path)) {
        const next = active && paths.has(active) ? active : (paths.values().next().value ?? null)
        setSelection(next ? { paths, anchor: next } : null)
        select(group, next)
        return
      }
      paths.add(path)
      setSelection({ paths, anchor: path })
    } else setSelection(null)
    select(group, path)
  }
  const action = group === 'changes' ? 'stage' : 'unstage'
  const verb = group === 'changes' ? 'Stage' : 'Unstage'
  const Icon = group === 'changes' ? Plus : Minus
  const heading = useRef<HTMLButtonElement>(null)
  const groupTarget: ChangeMenuTarget = { id: 'group', path: null }
  const fileTarget = (path: string): ChangeMenuTarget => ({ id: `file:${path}`, path })
  const menu = useAnchoredContextMenu({
    items: [groupTarget, ...files.map((file) => fileTarget(file.path))],
    disabled: false,
    hidden: !visible,
    scrollContainer,
  })
  const onMenuKey = (event: KeyboardEvent<HTMLButtonElement>, target: ChangeMenuTarget): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    menu.openFromButton(event.currentTarget, target, true)
  }
  useEffect(() => {
    const scroll = scrollContainer.current
    if (!scroll || !menu.openMenu) return
    const closeOnScroll = (): void => menu.handleScroll(scroll.scrollTop)
    scroll.addEventListener('scroll', closeOnScroll)
    return () => scroll.removeEventListener('scroll', closeOnScroll)
  }, [menu.openMenu, menu.handleScroll, scrollContainer])
  return (
    <section className="git-change-group" aria-label={groupLabels[group]}>
      <div
        className="git-group-heading"
        data-menu-open={menu.openMenu?.item.id === groupTarget.id || undefined}
        tabIndex={-1}
        onContextMenu={(event) => menu.openFromContextMenu(event, groupTarget)}
      >
        <button
          ref={heading}
          type="button"
          className="git-group-toggle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
          onKeyDown={(event) => onMenuKey(event, groupTarget)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          <strong>{groupLabels[group]}</strong>
          <span className="git-change-count">{files.length}</span>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={`${verb} all changes`}
          title={`${verb} all changes`}
          disabled={disabled || !files.length}
          onClick={() =>
            mutate(
              action,
              files.map((file) => file.path),
              true,
            )
          }
        >
          <Icon size={15} />
        </button>
      </div>
      <div id={id} hidden={!expanded} className="git-change-list">
        {files.map((file) => {
          const slash = file.path.lastIndexOf('/')
          const target = fileTarget(file.path)
          return (
            <div
              key={file.path}
              className={`git-file-row${selected.has(file.path) ? ' selected' : ''}`}
              data-menu-open={menu.openMenu?.item.id === target.id || undefined}
              tabIndex={-1}
              onContextMenu={(event) => menu.openFromContextMenu(event, target)}
            >
              <button
                type="button"
                className="git-file-select"
                aria-label={`View ${groupLabels[group]} diff for ${file.path}`}
                aria-pressed={selected.has(file.path)}
                aria-haspopup="menu"
                title={`${file.previousPath ? `${file.previousPath} → ` : ''}${file.path}`}
                onClick={(event) =>
                  choose(file.path, event.ctrlKey || event.metaKey, event.shiftKey)
                }
                onKeyDown={(event) => onMenuKey(event, target)}
              >
                <FileDiff size={14} />
                <span className="git-file-name">{file.path.slice(slash + 1)}</span>
                {slash >= 0 && <small>{file.path.slice(0, slash)}</small>}
                <span
                  className="git-file-status"
                  aria-label={statusLabels[file.status] ?? file.status}
                >
                  {file.status}
                </span>
              </button>
              <button
                type="button"
                className="icon-button git-file-action"
                aria-label={`${verb} ${file.path}`}
                title={`${verb} ${file.path}`}
                disabled={disabled || file.conflicted}
                onClick={() => mutate(action, [file.path])}
              >
                <Icon size={14} />
              </button>
            </div>
          )
        })}
        {!files.length && (
          <p className="git-group-empty">
            No {group === 'staged' ? 'staged' : 'unstaged'} changes.
          </p>
        )}
      </div>
      {menu.renderMenu(
        ({ path }) => `${groupLabels[group]} actions${path ? ` for ${path}` : ''}`,
        ({ path }) => {
          const targets = path
            ? selected.has(path)
              ? selectedFiles
              : files.filter((file) => file.path === path)
            : files
          const multiple = path && targets.length > 1
          return (
            <>
              <div className="git-menu-caption" title={path ?? undefined}>
                {multiple
                  ? `${targets.length} files · `
                  : path
                    ? `${path.split('/').at(-1)} · `
                    : ''}
                {groupLabels[group]}
              </div>
              <button
                type="button"
                role="menuitem"
                disabled={
                  disabled ||
                  (path ? files.find((file) => file.path === path)?.conflicted : !files.length)
                }
                onClick={(event) => {
                  menu.closeMenu(false)
                  if (event.detail) focusWithoutRing(heading.current)
                  else heading.current?.focus({ preventScroll: true })
                  mutate(
                    action,
                    targets.map((file) => file.path),
                    path ? undefined : true,
                  )
                }}
              >
                <Icon size={14} />
                {verb} {multiple ? `${targets.length} Files` : path ? 'Changes' : 'All Changes'}
              </button>
              {path && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={(event) => {
                    menu.closeMenu(true, Boolean(event.detail))
                    choose(path, false, false)
                  }}
                >
                  <FileDiff size={14} /> View Diff
                </button>
              )}
              {path && group === 'changes' && (
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  disabled={disabled || !targets.every(canDiscardGitChange)}
                  onClick={(event) => {
                    menu.closeMenu(true, Boolean(event.detail))
                    setPending({ files: targets, revision })
                  }}
                >
                  <Undo2 size={14} />{' '}
                  {multiple ? `Discard Changes in ${targets.length} Files…` : 'Discard Changes…'}
                </button>
              )}
            </>
          )
        },
      )}
      {visible && pending && (
        <GitDiscardDialog
          files={pending.files}
          disabled={disabled}
          close={() => setPending(null)}
          confirm={() => {
            setPending(null)
            discard(
              pending.files.map((file) => file.path),
              pending.revision,
            )
          }}
        />
      )}
    </section>
  )
}
