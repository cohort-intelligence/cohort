import { describe, expect, it } from 'vitest'
import { projectFixture } from '../support/renderer'
import type { SourceWorkspace } from '../../src/shared/contracts'
import {
  projectDirectory,
  sameWorkspaceTarget,
  workspaceLabel,
} from '../../src/shared/project-workspace'

const workspace: SourceWorkspace = {
  id: 'context',
  path: '/repo',
  repositoryPath: '/repo/.git',
  branch: 'main',
  head: 'head',
}

describe('project workspaces', () => {
  it('keeps the original folder stable while routing source access to the selection', () => {
    const project = projectFixture()
    expect(projectDirectory(project)).toBe(project.path)
    project.workspace = workspace
    expect(projectDirectory(project)).toBe('/repo')
    expect(project.path).toBe('Q:\\project')
  })

  it('compares application targets independently of navigation epochs but distinguishes branch aliases', () => {
    const revisited: SourceWorkspace = { ...workspace, id: 'new-context' }
    expect(sameWorkspaceTarget(workspace, revisited)).toBe(true)
    expect(sameWorkspaceTarget(workspace, { ...workspace, branch: 'other-at-same-commit' })).toBe(
      false,
    )
    expect(sameWorkspaceTarget(workspace, { ...workspace, path: '/linked' })).toBe(false)
    expect(sameWorkspaceTarget(workspace, { ...workspace, repositoryPath: '/other/.git' })).toBe(
      false,
    )
  })

  it('labels detached and non-Git contexts without inventing a branch', () => {
    expect(workspaceLabel({ ...workspace, branch: null, head: '1234567890' })).toBe(
      'Detached 12345678 · /repo',
    )
    expect(workspaceLabel({ ...workspace, branch: null, head: null })).toBe('No Git branch · /repo')
  })
})
