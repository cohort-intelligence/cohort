import { randomUUID } from 'node:crypto'

import {
  errorMessage,
  type Project,
  type SourceWorkspace,
  type WorkspaceCommand,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { projectDirectory, sameWorkspaceTarget } from '../../shared/project-workspace'

import { OperationRegistry, type Operation } from '../agents/operations'
import { hasErrorCode, inspectProject, git, isWithin } from '../projects/project-files'
import {
  inspectWorkspace,
  listRepositoryWorkspaces,
  pathIdentity,
  repositoryWorkspace,
  requireSwitchable,
  resolveWorkspaceBase,
  runCheckoutSwitch,
  switchWorkspaceBranch,
  validateBranchName,
  worktreeDestination,
  type WorkspaceInspection,
} from '../projects/source-workspaces'

export type WorkspaceSelectionCommand = Extract<
  WorkspaceCommand,
  {
    type:
      | typeof COMMAND.selectWorkspace
      | typeof COMMAND.switchBranch
      | typeof COMMAND.createBranch
      | typeof COMMAND.createWorktree
  }
>

function isTransientIndexLock(error: unknown): boolean {
  const text =
    typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    typeof error.stderr === 'string'
      ? `${errorMessage(error)}\n${error.stderr}`
      : errorMessage(error)
  return text.includes('index.lock') && text.includes('File exists')
}

async function gitMutation(root: string, ...args: string[]): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await git(root, ...args)
    } catch (error) {
      if (attempt >= 4 || !isTransientIndexLock(error)) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, 75))
    }
  }
}

interface WorkspaceSourcesHost {
  dataDirectory(): string
  operations: OperationRegistry
  project(id: string): Project
  closing(): boolean
  checkStopped(operation: Operation): void
  invalidated(operation: Operation, workspace: SourceWorkspace): void
  track<T>(work: Promise<T>): Promise<T>
  persist(): Promise<void>
}

export class WorkspaceSources {
  private readonly workspaceChanges = new Set<string>()
  private readonly sourceMutations = new Set<string>()
  private readonly gitMutations = new Map<string, Promise<void>>()
  private sourceMonitor: ReturnType<typeof setInterval> | null = null
  private checkingSources = false
  constructor(private readonly host: WorkspaceSourcesHost) {}
  workspaceContext(inspection: WorkspaceInspection, previous?: SourceWorkspace): SourceWorkspace {
    const value = {
      path: inspection.path,
      repositoryPath: inspection.repositoryPath,
      branch: inspection.branch,
      head: inspection.head,
    }
    return {
      ...value,
      id:
        previous && sameWorkspaceTarget(previous, value) && previous.head === value.head
          ? previous.id
          : randomUUID(),
    }
  }

  requireSourceOutsideData(directory: string): void {
    const data = this.host.dataDirectory()
    if (isWithin(directory, data) || isWithin(data, directory)) {
      throw new Error(
        'Application data must be outside the source project, and source workspaces must be outside application data.',
      )
    }
  }

  async inspectSource(project: Project, directory = projectDirectory(project)) {
    const pendingGit = this.gitMutations.get(pathIdentity(directory))
    if (pendingGit) await pendingGit
    this.requireSourceOutsideData(directory)
    const workspace = await inspectWorkspace(directory)
    this.requireSourceOutsideData(workspace.path)
    if (
      project.workspace?.repositoryPath &&
      workspace.repositoryPath !== project.workspace.repositoryPath
    ) {
      throw new Error('This directory no longer belongs to the project repository.')
    }
    const inspection = await inspectProject(workspace.path)
    if (workspace.head !== inspection.codeState.head) {
      throw new Error('The workspace changed during inspection. Try again.')
    }
    return { workspace, inspection }
  }

  async scan(project: Project): Promise<void> {
    const directory = projectDirectory(project)
    const selectionId = project.workspace?.id
    const pendingGit = this.gitMutations.get(pathIdentity(directory))
    if (pendingGit) await pendingGit
    if (projectDirectory(project) !== directory || project.workspace?.id !== selectionId) return
    try {
      const { workspace, inspection } = await this.inspectSource(project, directory)
      const repository = workspace.repositoryPath
        ? await listRepositoryWorkspaces(workspace.path)
        : { worktrees: [], branches: [] }
      if (projectDirectory(project) !== directory || project.workspace?.id !== selectionId) return
      if (!project.workspace) project.path = workspace.path
      Object.assign(project, inspection, repository, {
        workspace: this.workspaceContext(workspace, project.workspace),
        gitOperation: workspace.operation,
        scanError: null,
      })
    } catch (error) {
      if (projectDirectory(project) !== directory || project.workspace?.id !== selectionId) return
      project.scanError = errorMessage(error)
      project.files = []
      project.changes = []
      project.changeSummary = undefined
      project.codeState = null
      project.branch = null
    }
  }

  activateWorkspace(project: Project, workspace: WorkspaceInspection): void {
    project.workspace = this.workspaceContext(workspace, project.workspace)
  }

  private async sourceMutation<T>(path: string, work: () => Promise<T>): Promise<T> {
    const key = pathIdentity(path)
    if (
      this.sourceMutations.has(key) ||
      this.gitMutations.has(key) ||
      [...this.host.operations.values()].some(
        (operation) =>
          operation.sourceWorkspace &&
          pathIdentity(operation.sourceWorkspace.path) === key &&
          (operation.sourceAccess || operation.sourceReaders > 0),
      )
    ) {
      throw new Error(`Stop or wait for active work using ${path} before switching branches.`)
    }

    this.sourceMutations.add(key)
    try {
      return await work()
    } finally {
      this.sourceMutations.delete(key)
    }
  }

  async mutateGit<T>(path: string, work: () => Promise<T>): Promise<T> {
    const key = pathIdentity(path)
    if (this.sourceMutations.has(key) || this.gitMutations.has(key)) {
      throw new Error(
        `Wait for the current Git or branch operation in ${path} to finish before changing Git state.`,
      )
    }

    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.gitMutations.set(key, pending)
    try {
      const before = await inspectWorkspace(path).catch(() => null)
      const result = await work()
      if (before?.repositoryPath) {
        const after = await inspectWorkspace(path).catch(() => null)
        if (after && sameWorkspaceTarget(before, after) && after.head !== before.head) {
          for (const operation of this.host.operations.values()) {
            const expected = operation.sourceWorkspace
            if (
              expected &&
              pathIdentity(expected.path) === key &&
              sameWorkspaceTarget(expected, after) &&
              expected.head === before.head
            ) {
              expected.head = after.head
            }
          }
        }
      }
      return result
    } finally {
      this.gitMutations.delete(key)
      finish()
    }
  }

  async initGitRepository(project: Project): Promise<WorkspaceInspection> {
    if (this.workspaceChanges.has(project.id)) {
      throw new Error('A workspace change is already in progress for this project.')
    }
    this.workspaceChanges.add(project.id)
    try {
      const directory = projectDirectory(project)
      this.requireSourceOutsideData(directory)
      return await this.mutateGit(directory, async () => {
        const before = await inspectWorkspace(directory)
        if (!before.repositoryPath) {
          try {
            await gitMutation(directory, 'init')
          } catch (error) {
            if (hasErrorCode(error, 'ENOENT'))
              throw new Error(
                'Git is not available on PATH. Install Git to initialize a repository.',
                { cause: error },
              )
            throw error
          }
        }
        const after = await inspectWorkspace(directory)
        if (!after.repositoryPath)
          throw new Error('Git repository could not be initialized in this folder.')
        return after
      })
    } finally {
      this.workspaceChanges.delete(project.id)
    }
  }

  requireDirectoryAvailable(path: string): void {
    if (this.sourceMutations.has(pathIdentity(path)))
      throw new Error('The source workspace is changing. Wait, then refresh the workspace tool.')
  }

  async changeWorkspace(command: WorkspaceSelectionCommand): Promise<void> {
    const project = this.host.project(command.projectId)
    if (this.workspaceChanges.has(project.id)) {
      throw new Error('A workspace change is already in progress for this project.')
    }
    this.workspaceChanges.add(project.id)
    try {
      const repositoryPath = project.workspace?.repositoryPath ?? null
      if (!repositoryPath) throw new Error('This project is not a Git working tree.')
      if (command.type === COMMAND.selectWorkspace) {
        const workspace = await repositoryWorkspace(command.path, repositoryPath, command.path)
        this.activateWorkspace(project, workspace)
      } else if (command.type === COMMAND.switchBranch) {
        const workspace = await repositoryWorkspace(
          command.expected.path,
          repositoryPath,
          command.expected.path,
        )
        if (workspace.branch !== command.branch) {
          await this.sourceMutation(workspace.path, async () => {
            await requireSwitchable(workspace.path, command.expected)
            await switchWorkspaceBranch(workspace.path, command.branch, Boolean(command.force))
          })
        }
        this.activateWorkspace(project, await inspectWorkspace(workspace.path))
      } else if (command.type === COMMAND.createBranch) {
        const root = projectDirectory(project)
        await validateBranchName(root, command.name)
        const head = await resolveWorkspaceBase(root, command.base)
        if (command.checkout) {
          const workspace = await repositoryWorkspace(
            command.expected.path,
            repositoryPath,
            command.expected.path,
          )
          await this.sourceMutation(workspace.path, async () => {
            await requireSwitchable(workspace.path, command.expected)
            await runCheckoutSwitch(
              workspace.path,
              ['-c', command.name, head],
              Boolean(command.force),
            )
          })
          this.activateWorkspace(project, await inspectWorkspace(workspace.path))
        } else {
          await gitMutation(root, 'branch', '--', command.name, head)
        }
      } else {
        const root = projectDirectory(project)
        await validateBranchName(root, command.branch)
        const head = await resolveWorkspaceBase(root, command.base)
        const { worktrees } = await listRepositoryWorkspaces(root)
        const destination = await worktreeDestination(command.path, [
          this.host.dataDirectory(),
          ...worktrees.map((tree) => tree.path),
        ])
        if (!command.createBranch) {
          if (command.base.kind !== 'branch' || command.base.value !== command.branch) {
            throw new Error('Choose the existing branch itself as the worktree base.')
          }
          const occupied = worktrees.find((tree) => tree.branch === command.branch)
          if (occupied)
            throw new Error(
              `This branch is already checked out at ${occupied.path}. Open that worktree instead.`,
            )
        }
        await gitMutation(
          root,
          'worktree',
          'add',
          ...(command.createBranch ? ['-b', command.branch] : []),
          '--',
          destination,
          command.createBranch ? head : command.branch,
        )
        const created = await inspectWorkspace(destination)
        if (created.head !== head || created.branch !== command.branch) {
          throw new Error(
            'The branch moved during creation. The created worktree is retained; inspect it before entering.',
          )
        }
        if (command.open) this.activateWorkspace(project, created)
      }
    } finally {
      await this.scan(project)
      this.workspaceChanges.delete(project.id)
    }
  }

  operationSource(projectId: string): SourceWorkspace | undefined {
    const workspace = this.host.project(projectId).workspace
    if (workspace && this.sourceMutations.has(pathIdentity(workspace.path)))
      throw new Error('A branch switch is changing this working directory. Wait for it to finish.')
    return workspace && structuredClone(workspace)
  }

  syncSourceMonitor(): void {
    const active =
      !this.host.closing() &&
      [...this.host.operations.values()].some(
        (operation) =>
          operation.sourceWorkspace &&
          !operation.controller.signal.aborted &&
          (operation.sourceAccess || operation.sourceReaders > 0),
      )
    if (active && !this.sourceMonitor) {
      this.sourceMonitor = setInterval(() => this.monitorSources(), 1_000)
      this.sourceMonitor.unref()
    } else if (!active && this.sourceMonitor) {
      clearInterval(this.sourceMonitor)
      this.sourceMonitor = null
    }
  }

  async validateSource(operation: Operation): Promise<void> {
    this.host.checkStopped(operation)
    const expected = operation.sourceWorkspace
    if (!expected || (!operation.sourceAccess && operation.sourceReaders === 0)) return
    const pendingGit = this.gitMutations.get(pathIdentity(expected.path))
    if (pendingGit) {
      await pendingGit
      this.host.checkStopped(operation)
      if (!operation.sourceAccess && operation.sourceReaders === 0) return
    }
    try {
      const actual = await inspectWorkspace(expected.path)
      this.host.checkStopped(operation)
      if (!operation.sourceAccess && operation.sourceReaders === 0) return
      if (!sameWorkspaceTarget(expected, actual) || actual.head !== expected.head) {
        throw new Error(
          'The working directory branch, HEAD or repository changed. The workspace context was refreshed; continue in a new turn.',
        )
      }
    } catch (error) {
      if (operation.controller.signal.aborted || this.host.closing()) throw error
      operation.sourceError = errorMessage(error)
      this.host.invalidated(operation, expected)
      const project = this.host.project(operation.projectId)
      if (projectDirectory(project) === expected.path) await this.scan(project)
      await this.host.persist()

      throw error
    }
  }

  private monitorSources(): void {
    if (this.host.closing() || this.checkingSources) return
    const operations = [...this.host.operations.values()].filter(
      (operation) =>
        !operation.controller.signal.aborted &&
        operation.sourceWorkspace &&
        (operation.sourceAccess || operation.sourceReaders > 0),
    )
    if (!operations.length) return
    this.checkingSources = true
    void this.host
      .track(
        (async () => {
          try {
            await Promise.all(
              operations.map(async (operation) => {
                try {
                  await this.validateSource(operation)
                } catch (error) {
                  console.warn('Source operation interrupted:', errorMessage(error))
                }
              }),
            )
          } finally {
            this.checkingSources = false
          }
        })(),
      )
      .catch((error: unknown) => {
        console.error('Workspace context monitoring failed:', error)
      })
  }
  stopMonitoring(): void {
    if (this.sourceMonitor) clearInterval(this.sourceMonitor)
    this.sourceMonitor = null
  }
}
