import type { Project } from '../../shared/contracts'

import { workspaceLabel } from '../../shared/project-workspace'
import type { SourceWorkspaceFormState } from './useSourceWorkspaceForm'
export function renderSourceWorkspaceFields({
  project,
  form,
}: {
  project: Project
  form: SourceWorkspaceFormState
}) {
  const {
    mode,
    path,
    setPath,
    localTree,
    branch,
    setBranch,
    baseKey,
    setBaseKey,
    name,
    setName,
    setDestination,
    existingBranch,
    setExistingBranch,
    branches,
    worktrees,
    base,
    occupied,
    existingOccupied,
    worktreePath,
  } = form
  return mode === 'select' ? (
    <>
      <label className="field">
        Working directory
        <select value={path} onChange={(event) => setPath(event.target.value)}>
          <option value={project.path}>Local folder: {project.path}</option>
          <optgroup label="Existing worktrees">
            {worktrees
              .filter((tree) => tree.path !== project.path)
              .map((tree) => (
                <option key={tree.path} value={tree.path} disabled={tree.prunable !== null}>
                  {workspaceLabel(tree)}
                  {tree.locked !== null ? ' (locked)' : ''}
                  {tree.prunable !== null ? ' (unavailable)' : ''}
                </option>
              ))}
          </optgroup>
        </select>
      </label>
      {path === project.path ? (
        <label className="field">
          Branch in local folder
          <select required value={branch} onChange={(event) => setBranch(event.target.value)}>
            {!localTree?.branch && <option value="">Choose a local branch</option>}
            {branches.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
                {worktrees.some((tree) => tree.branch === item.name && tree.path !== project.path)
                  ? ' (in another worktree)'
                  : ''}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="mono workspace-path">
          {worktrees.find((tree) => tree.path === path) &&
            workspaceLabel(worktrees.find((tree) => tree.path === path)!)}
        </p>
      )}
      {occupied && path === project.path && (
        <p className="warning">
          This branch is checked out at {occupied.path}. Continue to open that worktree without
          checking out in the local folder.
        </p>
      )}
    </>
  ) : (
    <>
      {mode === 'worktree' && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={existingBranch}
            onChange={(event) => {
              setExistingBranch(event.target.checked)
              if (event.target.checked) setBaseKey(`branch:${branches[0]?.name ?? ''}`)
            }}
          />
          Use an existing branch
        </label>
      )}
      <label className="field">
        Base
        <select required value={baseKey} onChange={(event) => setBaseKey(event.target.value)}>
          <option value="">Choose a committed base</option>
          <optgroup label="Local branches">
            {branches.map((item) => (
              <option key={item.name} value={`branch:${item.name}`}>
                {item.name} · {item.head.slice(0, 8)}
              </option>
            ))}
          </optgroup>
          {!(mode === 'worktree' && existingBranch) && (
            <optgroup label="Worktree HEAD commits">
              {worktrees.map((tree) => (
                <option
                  key={tree.path}
                  value={`worktree:${tree.path}`}
                  disabled={!tree.head || tree.prunable !== null}
                >
                  {workspaceLabel(tree)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {(!existingBranch || mode === 'branch') && (
        <label className="field">
          New branch name
          <input
            name="branch"
            required
            value={name}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      )}
      <p className={mode === 'branch' ? 'field' : 'muted'}>
        Starts at HEAD{base ? ` (${base.head.slice(0, 8)})` : ''}.
        {mode === 'worktree' ? ' Uncommitted and ignored files stay in the original folder.' : ''}
      </p>
      {mode === 'worktree' && (
        <>
          <label className="field">
            New worktree directory
            <input
              name="destination"
              required
              value={worktreePath}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setDestination(event.target.value)}
            />
          </label>
          {existingOccupied && (
            <p className="warning">
              This branch is already checked out at {existingOccupied.path}. Open that worktree
              instead.
            </p>
          )}
        </>
      )}
    </>
  )
}
