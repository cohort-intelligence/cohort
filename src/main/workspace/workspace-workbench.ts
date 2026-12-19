import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Project } from '../../shared/contracts'
import { isPersonal, PERSONAL_SPACE_ID } from '../../shared/personal'
import { projectDirectory } from '../../shared/project-workspace'
import {
  sameWorkbenchScope,
  type WorkbenchContext,
  type WorkbenchFile,
  type WorkbenchScope,
} from '../../shared/workbench'
import type { GitDiff, GitMutation, GitSelection, GitSnapshot } from '../../shared/git-diffs'
import type {
  GitRemoteBranch,
  GitRemotePlan,
  GitRemoteRequest,
  GitRemoteResult,
  GitUpstreamRequest,
  GitUpstreamResult,
} from '../../shared/git-remote'
import { pathIdentity } from '../projects/source-workspaces'
import { readProjectFile } from '../projects/project-files'
import { mutateGit, readGitDiff, readGitSnapshot } from '../projects/git-diffs'
import {
  hasSeparateGitPush,
  readGitRemoteTargets,
  sendGitBranch,
  updateGitUpstream,
} from '../projects/git-remote'
import type { WorkspaceSources } from './workspace-sources'

interface WorkspaceWorkbenchHost {
  requireOpen(): void
  project(id: string): Project
  repositoryProject(id: string): Project
  publish(): void
  track<T>(promise: Promise<T>): Promise<T>
  trackPassiveRead<T>(promise: Promise<T>): Promise<T>
}

export class WorkspaceWorkbench {
  constructor(
    private readonly sources: WorkspaceSources,
    private readonly host: WorkspaceWorkbenchHost,
  ) {}

  workbenchContext(projectId: string): Promise<WorkbenchContext> {
    this.host.requireOpen()
    return this.host.track(
      (async () => {
        const project = this.host.project(projectId)
        if (isPersonal(project)) {
          const directory = await realpath(homedir())
          return {
            scope: {
              projectId,
              sourceId: PERSONAL_SPACE_ID,
              directoryKey: createHash('sha256')
                .update(`${PERSONAL_SPACE_ID}\0${pathIdentity(directory)}`)
                .digest('hex'),
            },
            directory,
          }
        }
        const path = projectDirectory(project)
        const sourceId = project.workspace?.id ?? project.id
        this.sources.requireDirectoryAvailable(path)
        const directory = await realpath(path)
        this.host.requireOpen()
        if (
          projectDirectory(project) !== path ||
          (project.workspace?.id ?? project.id) !== sourceId
        )
          throw new Error('The source workspace changed. Try opening the tool again.')
        this.sources.requireDirectoryAvailable(directory)
        return {
          scope: {
            projectId,
            sourceId,
            directoryKey: createHash('sha256').update(pathIdentity(directory)).digest('hex'),
          },
          directory,
        }
      })(),
    )
  }

  async resolveWorkbenchScope(scope: WorkbenchScope): Promise<WorkbenchContext> {
    const context = await this.workbenchContext(scope.projectId)
    if (!sameWorkbenchScope(context.scope, scope))
      throw new Error('The source workspace changed. Refresh or reopen the workspace tool.')
    return context
  }

  async resolveTerminalScope(scope: WorkbenchScope): Promise<WorkbenchContext> {
    const context = await this.workbenchContext(scope.projectId)
    if (context.scope.directoryKey !== scope.directoryKey)
      throw new Error('The source workspace changed. Refresh or reopen the workspace tool.')
    return context
  }

  readWorkbenchFile(scope: WorkbenchScope, path: string): Promise<WorkbenchFile> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.track(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const file = await readProjectFile(context.directory, path)
        await this.resolveWorkbenchScope(scope)
        return { scope, file }
      })(),
    )
  }

  gitStatus(scope: WorkbenchScope): Promise<GitSnapshot> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.trackPassiveRead(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const snapshot = await readGitSnapshot(context)
        if (
          snapshot.state === 'ready' &&
          snapshot.branch &&
          snapshot.upstream &&
          (await hasSeparateGitPush(context.directory, snapshot.branch))
        )
          snapshot.separatePush = true
        await this.resolveWorkbenchScope(scope)
        return snapshot
      })(),
    )
  }

  gitDiff(scope: WorkbenchScope, selection: GitSelection, revision: string): Promise<GitDiff> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.trackPassiveRead(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const diff = await readGitDiff(context, selection, revision)
        await this.resolveWorkbenchScope(scope)
        return diff
      })(),
    )
  }

  mutateGit(scope: WorkbenchScope, mutation: GitMutation): Promise<void> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.track(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const project = this.host.project(scope.projectId)
        await this.sources.mutateGit(context.directory, () =>
          mutateGit(context, mutation, this.gitScopeValidation(project, scope)),
        )
        await this.sources.scan(project)
        this.host.publish()
      })(),
    )
  }

  gitRemoteTargets(scope: WorkbenchScope, branch: GitRemoteBranch): Promise<GitRemotePlan> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.trackPassiveRead(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const targets = await readGitRemoteTargets(context, branch)
        await this.resolveWorkbenchScope(scope)
        return targets
      })(),
    )
  }

  gitSendBranch(scope: WorkbenchScope, request: GitRemoteRequest): Promise<GitRemoteResult> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.track(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const project = this.host.project(scope.projectId)
        return this.sources.mutateGit(context.directory, () =>
          sendGitBranch(context, request, this.gitScopeValidation(project, scope)),
        )
      })(),
    )
  }

  gitUpdateUpstream(
    scope: WorkbenchScope,
    request: GitUpstreamRequest,
  ): Promise<GitUpstreamResult> {
    this.host.requireOpen()
    this.host.repositoryProject(scope.projectId)
    return this.host.track(
      (async () => {
        const context = await this.resolveWorkbenchScope(scope)
        const project = this.host.project(scope.projectId)
        const result = await this.sources.mutateGit(
          context.directory,
          () => updateGitUpstream(context, request, this.gitScopeValidation(project, scope)),
          { fastForward: request.action === 'pull' },
        )
        if (result.status === 'done' && result.head !== request.head) {
          await this.sources.scan(project)
          this.host.publish()
          if (project.scanError) return { ...result, refreshError: project.scanError }
        }
        return result
      })(),
    )
  }

  private gitScopeValidation(project: Project, scope: WorkbenchScope): () => void {
    const directory = projectDirectory(project)
    return () => {
      this.host.requireOpen()
      const current = this.host.project(scope.projectId)
      if (
        projectDirectory(current) !== directory ||
        (current.workspace?.id ?? current.id) !== scope.sourceId
      )
        throw new Error('The selected source workspace changed. Review Git Diffs again.')
    }
  }
}
