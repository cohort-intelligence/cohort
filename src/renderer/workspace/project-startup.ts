import type { Project } from '../../shared/contracts'
import { projectDirectory } from '../../shared/project-workspace'

export const TEAM_SETUP_PROMPT =
  'Help me set up an Agent Team for this workspace. Inspect the workspace structure and available Providers, Skills and MCP services first, then propose and create focused teammates for my workflow.'

export type StartupAction = 'worktree' | 'branch' | 'here'

export interface ProjectStartupState {
  isRepository: boolean
  hasCommittedHead: boolean
  currentBranch: string | null
  isWorktree: boolean
  isDirty: boolean
  inGitOperation: boolean
  recommended: StartupAction
  canCreateWorktree: boolean
  canCreateBranch: boolean
}

const DEFAULT_BRANCHES = new Set(['main', 'master'])

export function projectStartupState(project: Project): ProjectStartupState {
  const isRepository = Boolean(project.workspace?.repositoryPath)
  const currentBranch = project.workspace?.branch ?? project.branch
  const hasCommittedHead =
    isRepository && Boolean(project.workspace?.head || (project.branches?.length ?? 0) > 0)
  const isWorktree = projectDirectory(project) !== project.path
  const isDirty = project.changes.length > 0
  const inGitOperation = Boolean(project.gitOperation)
  const canCreateWorktree = isRepository && hasCommittedHead
  const canCreateBranch = isRepository && hasCommittedHead && !inGitOperation
  const isDefaultBranch = currentBranch !== null && DEFAULT_BRANCHES.has(currentBranch)

  let recommended: StartupAction = 'here'
  if (canCreateWorktree && isDefaultBranch && !isWorktree && !inGitOperation) {
    recommended = isDirty ? 'worktree' : 'branch'
  }

  return {
    isRepository,
    hasCommittedHead,
    currentBranch,
    isWorktree,
    isDirty,
    inGitOperation,
    recommended,
    canCreateWorktree,
    canCreateBranch,
  }
}
