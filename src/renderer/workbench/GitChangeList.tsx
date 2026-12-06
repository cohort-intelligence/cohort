import { useId, useState } from 'react'
import { ChevronDown, ChevronRight, FileDiff, Minus, Plus } from 'lucide-react'
import type { GitChange, GitChangeGroup } from '../../shared/git-diffs'
import type { WorkbenchGitTab } from '../../shared/workbench'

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

export function GitChangeList({
  group,
  files,
  view,
  disabled,
  select,
  mutate,
}: {
  group: GitChangeGroup
  files: GitChange[]
  view: WorkbenchGitTab
  disabled: boolean
  select(group: GitChangeGroup, path: string): void
  mutate(action: 'stage' | 'unstage', paths: string[]): void
}) {
  const [expanded, setExpanded] = useState(true)
  const id = useId()
  const action = group === 'changes' ? 'stage' : 'unstage'
  const verb = group === 'changes' ? 'Stage' : 'Unstage'
  return (
    <section className="git-change-group" aria-label={groupLabels[group]}>
      <div className="git-group-heading">
        <button
          type="button"
          className="git-group-toggle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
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
            )
          }
        >
          {group === 'changes' ? <Plus size={15} /> : <Minus size={15} />}
        </button>
      </div>
      <div id={id} hidden={!expanded} className="git-change-list">
        {files.map((file) => {
          const slash = file.path.lastIndexOf('/')
          return (
            <div
              key={file.path}
              className={`git-file-row${view.group === group && view.path === file.path ? ' selected' : ''}`}
            >
              <button
                type="button"
                className="git-file-select"
                aria-label={`View ${groupLabels[group]} diff for ${file.path}`}
                aria-pressed={view.group === group && view.path === file.path}
                title={`${file.previousPath ? `${file.previousPath} → ` : ''}${file.path}`}
                onClick={() => select(group, file.path)}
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
                {group === 'changes' ? <Plus size={14} /> : <Minus size={14} />}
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
    </section>
  )
}
