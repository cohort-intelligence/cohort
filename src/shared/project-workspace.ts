import type { Project, SourceWorkspace } from './contracts'

export function projectDirectory(project: Project): string {
  return project.workspace?.path ?? project.path
}

export function sameWorkspaceTarget(
  left: Pick<SourceWorkspace, 'path' | 'branch' | 'repositoryPath'>,
  right: Pick<SourceWorkspace, 'path' | 'branch' | 'repositoryPath'>,
): boolean {
  return (
    left.path === right.path &&
    left.repositoryPath === right.repositoryPath &&
    left.branch === right.branch
  )
}

export const CHECKOUT_CONFLICT_PREFIX = 'Conflicting local changes prevented checkout'

export function isCheckoutConflict(message: string | null | undefined): boolean {
  return Boolean(message?.includes(CHECKOUT_CONFLICT_PREFIX))
}

export function workspaceLabel(
  workspace: Pick<SourceWorkspace, 'path' | 'branch' | 'head'>,
): string {
  return `${workspace.branch ?? (workspace.head ? `Detached ${workspace.head.slice(0, 8)}` : 'No Git branch')} · ${workspace.path}`
}
