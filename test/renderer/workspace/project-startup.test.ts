import { describe, expect, it } from 'vitest'
import { projectFixture } from '../../support/renderer'
import { projectStartupState } from '../../../src/renderer/workspace/project-startup'

describe('Project startup state and recommendation', () => {
  it('treats folders without a Git repository as non-repository startup', () => {
    const project = projectFixture()
    project.workspace = {
      id: 'ws-local',
      path: project.path,
      repositoryPath: null,
      branch: null,
      head: null,
    }
    project.branch = null
    project.branches = []
    project.worktrees = []

    expect(projectStartupState(project)).toMatchObject({
      isRepository: false,
      hasCommittedHead: false,
      canCreateWorktree: false,
      canCreateBranch: false,
      recommended: 'here',
    })
  })

  it('recommends a new branch on a clean default branch and a new worktree on a dirty default branch', () => {
    const clean = projectFixture()
    clean.workspace = {
      id: 'ws-clean',
      path: clean.path,
      repositoryPath: `${clean.path}/.git`,
      branch: 'main',
      head: 'abc12345',
    }
    clean.branch = 'main'
    clean.changes = []
    clean.branches = [{ name: 'main', head: 'abc12345' }]

    expect(projectStartupState(clean)).toMatchObject({
      isRepository: true,
      hasCommittedHead: true,
      canCreateWorktree: true,
      canCreateBranch: true,
      recommended: 'branch',
    })

    const dirty = structuredClone(clean)
    dirty.changes = [{ path: 'src/app.ts', previousPath: null, status: 'M' }]
    expect(projectStartupState(dirty)).toMatchObject({
      isDirty: true,
      recommended: 'worktree',
    })
  })

  it('recommends starting in place on feature branches, worktrees, unborn repos, and active Git operations', () => {
    const feature = projectFixture()
    feature.workspace = {
      id: 'ws-feat',
      path: feature.path,
      repositoryPath: `${feature.path}/.git`,
      branch: 'feat/startup',
      head: 'abc12345',
    }
    feature.branch = 'feat/startup'
    expect(projectStartupState(feature).recommended).toBe('here')

    const worktree = structuredClone(feature)
    worktree.workspace = {
      ...worktree.workspace!,
      path: `${worktree.path}-wt`,
      branch: 'main',
    }
    worktree.branch = 'main'
    expect(projectStartupState(worktree)).toMatchObject({
      isWorktree: true,
      recommended: 'here',
    })

    const unborn = projectFixture()
    unborn.workspace = {
      id: 'ws-unborn',
      path: unborn.path,
      repositoryPath: `${unborn.path}/.git`,
      branch: 'main',
      head: null,
    }
    unborn.branch = 'main'
    unborn.branches = []
    expect(projectStartupState(unborn)).toMatchObject({
      isRepository: true,
      hasCommittedHead: false,
      canCreateWorktree: false,
      canCreateBranch: false,
      recommended: 'here',
    })

    const rebasing = structuredClone(feature)
    rebasing.workspace!.branch = 'main'
    rebasing.branch = 'main'
    rebasing.gitOperation = 'rebase'
    expect(projectStartupState(rebasing)).toMatchObject({
      inGitOperation: true,
      canCreateWorktree: true,
      canCreateBranch: false,
      recommended: 'here',
    })
  })
})
