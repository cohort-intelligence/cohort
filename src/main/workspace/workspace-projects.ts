import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { z } from 'zod'
import { COMMAND } from '../../shared/command-types'
import {
  errorMessage,
  type PersistentState,
  type Project,
  type WorkspaceCommand,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { MODEL_PROVIDER } from '../../shared/model-provider'
import { PERSONAL_SPACE_ID, workspaceContexts } from '../../shared/personal'
import { projectDirectory } from '../../shared/project-workspace'
import type { GlobalSettings } from '../../shared/settings'
import { defaultTeam } from '../../shared/team'
import {
  inspectWorkspace,
  listRepositoryWorkspaces,
  pathIdentity,
  repositoryId,
  type WorkspaceInspection,
} from '../projects/source-workspaces'
import type { ProviderStore } from '../providers/store'
import { toolProjectId, toolSessionId } from '../storage/paths'
import type { SettingsStore } from '../storage/settings-store'
import type { ToolServices } from '../tools/services'
import type { WorkspaceStore } from './store'
import { newDiscussion } from './workspace-record-commands'
import type { WorkspaceSources } from './workspace-sources'
import type { WorkspaceTeamSettings } from './workspace-team-settings'

export type ProjectWorkspaceCommand = Extract<
  WorkspaceCommand,
  {
    type:
      | typeof COMMAND.saveAgentTemplate
      | typeof COMMAND.deleteAgentTemplate
      | typeof COMMAND.saveAppearance
      | typeof COMMAND.saveTransparency
      | typeof COMMAND.saveSurfaceTransparency
      | typeof COMMAND.saveUpdateCheck
      | typeof COMMAND.saveTerminalFont
      | typeof COMMAND.reloadSettings
      | typeof COMMAND.removeProvider
      | typeof COMMAND.selectWorkspace
      | typeof COMMAND.switchBranch
      | typeof COMMAND.createBranch
      | typeof COMMAND.createWorktree
      | typeof COMMAND.initGitRepository
      | typeof COMMAND.selectPersonal
      | typeof COMMAND.openRecentWorkspace
      | typeof COMMAND.removeRecentWorkspace
      | typeof COMMAND.selectProject
      | typeof COMMAND.refresh
  }
>

const projectWorkspaceCommands = new Set<WorkspaceCommand['type']>([
  COMMAND.saveAgentTemplate,
  COMMAND.deleteAgentTemplate,
  COMMAND.saveAppearance,
  COMMAND.saveTransparency,
  COMMAND.saveSurfaceTransparency,
  COMMAND.saveUpdateCheck,
  COMMAND.saveTerminalFont,
  COMMAND.reloadSettings,
  COMMAND.removeProvider,
  COMMAND.selectWorkspace,
  COMMAND.switchBranch,
  COMMAND.createBranch,
  COMMAND.createWorktree,
  COMMAND.initGitRepository,
  COMMAND.selectPersonal,
  COMMAND.openRecentWorkspace,
  COMMAND.removeRecentWorkspace,
  COMMAND.selectProject,
  COMMAND.refresh,
])

export function isProjectWorkspaceCommand(
  command: WorkspaceCommand,
): command is ProjectWorkspaceCommand {
  return projectWorkspaceCommands.has(command.type)
}

export interface WorkspaceProjectsServices {
  store: WorkspaceStore
  settingsStore: SettingsStore
  providerStore: ProviderStore
  toolServices: ToolServices
  sources: WorkspaceSources
  teamSettings: WorkspaceTeamSettings
}

export interface WorkspaceProjectsHost {
  requireOpen(): void
  state(): PersistentState
  project(id: string): Project
  repositoryProject(id: string): Project
  teamIdle(projectId: string, operationId?: string): void
  globalSettingsError(): string | null
  setGlobalSettings(settings: GlobalSettings): void
  loadGlobalSettings(): Promise<void>
  changeProviders<T>(change: () => Promise<T>): Promise<T>
  invalidateProviderModels(id: string): void
  persist(): Promise<void>
  snapshot(): WorkspaceSnapshot
  track<T>(promise: Promise<T>): Promise<T>
}

export class WorkspaceProjects {
  constructor(
    private readonly services: WorkspaceProjectsServices,
    private readonly host: WorkspaceProjectsHost,
  ) {}

  rememberWorkspace(project: Project, lastOpenedAt = Date.now()): void {
    const state = this.host.state()
    const path = projectDirectory(project)
    const id = createHash('sha256').update(pathIdentity(path)).digest('hex')
    const entry = {
      id,
      projectId: project.id,
      path,
      name: basename(path) || path,
      branch: project.workspace?.branch ?? project.branch,
      worktree: pathIdentity(path) !== pathIdentity(project.path),
      lastOpenedAt,
    }
    state.recentWorkspaces = [
      entry,
      ...(state.recentWorkspaces ?? []).filter((item) => item.id !== id),
    ]
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, 20)
  }

  openProject(path: string, exactWorkspace = false): Promise<WorkspaceSnapshot> {
    return this.openDirectory(path, exactWorkspace ? 'exact' : 'folder')
  }

  private openDirectory(
    path: string,
    mode: 'folder' | 'exact' | 'recent',
  ): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    return this.host.track(
      (async () => {
        let root = resolve(z.string().trim().min(1).parse(path))
        try {
          root = await realpath(root)
        } catch {
          /* A failed scan is still visible in navigation. */
        }
        this.host.requireOpen()
        let workspace: WorkspaceInspection | undefined
        try {
          workspace = await inspectWorkspace(root)
          root = workspace.path
        } catch (error) {
          if (
            !(
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 'ENOENT'
            )
          )
            throw error
        }
        if (mode === 'recent' && (!workspace || pathIdentity(root) !== pathIdentity(path)))
          throw new Error(
            'This recent folder is no longer a standalone workspace. Use Open folder to choose the intended workspace.',
          )
        this.services.sources.requireSourceOutsideData(root)
        const id = repositoryId(workspace ?? { path: root, repositoryPath: null })
        let primary = root
        if (workspace?.repositoryPath) {
          const { worktrees } = await listRepositoryWorkspaces(root)
          primary = worktrees.find((tree) => tree.main)?.path ?? root
        }
        const state = this.host.state()
        let recovered: PersistentState | null = null
        if (!state.projects.some((entry) => entry.id === id)) {
          recovered = await this.services.store.loadRepository(id)
          if (recovered)
            await Promise.all([
              this.services.toolServices.grants.read(toolProjectId(id)),
              ...recovered.discussions.map((discussion) =>
                this.services.toolServices.grants.read(toolSessionId(id, discussion.id)),
              ),
            ])
        }
        let project = state.projects.find((entry) => entry.id === id)
        if (!project && recovered) {
          state.projects.push(...recovered.projects)
          state.discussions.push(...recovered.discussions)
          state.knowledge.push(...recovered.knowledge)
          state.executions.push(...recovered.executions)
          state.checks.push(...recovered.checks)
          state.activities.push(...recovered.activities)
          project = recovered.projects[0]!
        }
        if (!project) {
          project = {
            id,
            path: primary,
            name: basename(primary) || primary,
            branch: null,
            team: defaultTeam(),
            files: [],
            changes: [],
            scripts: {},
            codeState: null,
            scanError: null,
            lastOpenedAt: Date.now(),
          }
          state.projects.push(project)
          if (workspace) this.services.sources.activateWorkspace(project, workspace)
        } else if (
          workspace &&
          (mode !== 'folder' || pathIdentity(root) !== pathIdentity(project.path))
        ) {
          this.services.sources.activateWorkspace(project, workspace)
        }
        project.lastOpenedAt = Date.now()
        state.activeProjectId = project.id
        if (!this.services.teamSettings.loaded(project.id))
          await this.services.teamSettings.loadRepositorySettings(project)
        await this.services.sources.scan(project)
        if (mode === 'recent' && !state.discussions.some((item) => item.projectId === project.id)) {
          state.discussions.push(
            newDiscussion(project, this.services.teamSettings.coordinator(project)),
          )
        }
        this.rememberWorkspace(project)
        await this.host.persist()
        return this.host.snapshot()
      })(),
    )
  }

  async execute(command: ProjectWorkspaceCommand): Promise<void> {
    switch (command.type) {
      case COMMAND.saveAgentTemplate:
      case COMMAND.deleteAgentTemplate:
      case COMMAND.saveAppearance:
      case COMMAND.saveTransparency:
      case COMMAND.saveSurfaceTransparency:
      case COMMAND.saveUpdateCheck:
      case COMMAND.saveTerminalFont: {
        const globalError = this.host.globalSettingsError()
        if (globalError) throw new Error(globalError)
        const updated = await this.services.settingsStore.updateGlobal((settings) => {
          switch (command.type) {
            case COMMAND.saveAgentTemplate:
            case COMMAND.deleteAgentTemplate: {
              const { id, revision } =
                command.type === COMMAND.saveAgentTemplate ? command.template : command
              const agentTemplates = [...settings.agentTemplates]
              const index = agentTemplates.findIndex((entry) => entry.id === id)
              if ((agentTemplates[index]?.revision ?? 0) !== revision)
                throw new Error(
                  'Agent template changed or was deleted. Reload settings before trying again.',
                )
              if (command.type === COMMAND.deleteAgentTemplate) agentTemplates.splice(index, 1)
              else {
                const { builtinId: _origin, ...template } = command.template
                const builtinId = agentTemplates[index]?.builtinId
                agentTemplates[index < 0 ? agentTemplates.length : index] = {
                  ...template,
                  ...(builtinId && { builtinId }),
                  plugins: template.plugins.filter(
                    ({ id }) => !settings.removedPlugins?.some((entry) => entry.id === id),
                  ),
                  revision: revision + 1,
                }
              }
              return { ...settings, agentTemplates }
            }
            case COMMAND.saveAppearance:
              return { ...settings, appearance: command.appearance }
            case COMMAND.saveTransparency:
              return { ...settings, reduceTransparency: command.reduceTransparency }
            case COMMAND.saveSurfaceTransparency:
              return { ...settings, surfaceTransparency: command.surfaceTransparency }
            case COMMAND.saveUpdateCheck:
              return { ...settings, checkForUpdatesOnStartup: command.checkForUpdatesOnStartup }
            case COMMAND.saveTerminalFont:
              return { ...settings, terminalFontFamily: command.terminalFontFamily }
          }
        })
        this.host.setGlobalSettings(updated)
        return
      }
      case COMMAND.reloadSettings:
        if (command.projectId) {
          const project = this.host.repositoryProject(command.projectId)
          this.host.teamIdle(project.id)
          await this.services.teamSettings.loadRepositorySettings(project)
          if (project.settingsError) throw new Error(project.settingsError)
        } else {
          await this.host.changeProviders(async () => {
            await this.host.loadGlobalSettings()
            const globalError = this.host.globalSettingsError()
            if (globalError) throw new Error(globalError)
          })
        }
        return
      case COMMAND.removeProvider:
        await this.host.changeProviders(async () => {
          for (const project of workspaceContexts(this.host.state())) {
            const references = [
              project.team.defaults.provider,
              ...project.team.members.map((member) => member.provider),
            ]
            if (
              references.some(
                (provider) =>
                  provider?.type === MODEL_PROVIDER.profile && provider.id === command.id,
              )
            )
              throw new Error(
                `This Provider is used by "${project.name}". Change its Team and Agent bindings before removing it.`,
              )
          }
          await this.services.providerStore.remove(command.id)
          this.host.invalidateProviderModels(command.id)
        })
        return
      case COMMAND.selectWorkspace:
      case COMMAND.switchBranch:
      case COMMAND.createBranch:
      case COMMAND.createWorktree:
        this.host.repositoryProject(command.projectId)
        await this.services.sources.changeWorkspace(command)
        if (
          command.type === COMMAND.selectWorkspace ||
          (command.type === COMMAND.createWorktree && command.open)
        )
          this.rememberWorkspace(this.host.project(command.projectId))
        return
      case COMMAND.initGitRepository: {
        const project = this.host.repositoryProject(command.projectId)
        this.host.teamIdle(project.id)
        const oldId = project.id
        const preservedTeam = structuredClone(project.team)
        const initialized = await this.services.sources.initGitRepository(project)
        const newId = repositoryId(initialized)
        project.path = initialized.path
        this.services.sources.activateWorkspace(project, initialized)
        const state = this.host.state()
        if (newId !== oldId) {
          const existing = state.projects.find((item) => item.id === newId)
          if (existing) state.projects = state.projects.filter((item) => item.id !== newId)
          project.id = newId
          if (state.activeProjectId === oldId) state.activeProjectId = newId
          for (const item of state.discussions) if (item.projectId === oldId) item.projectId = newId
          for (const item of state.knowledge) if (item.projectId === oldId) item.projectId = newId
          for (const item of state.executions) if (item.projectId === oldId) item.projectId = newId
          for (const item of state.checks) if (item.projectId === oldId) item.projectId = newId
          for (const item of state.activities) if (item.projectId === oldId) item.projectId = newId
          await this.services.teamSettings.loadRepositorySettings(project)
          if (!project.settingsError)
            await this.services.teamSettings.commitTeam(project, preservedTeam)
        }
        await this.services.sources.scan(project)
        this.rememberWorkspace(project)
        return
      }
      case COMMAND.selectPersonal:
        this.host.project(PERSONAL_SPACE_ID)
        this.host.state().activeProjectId = null
        return
      case COMMAND.openRecentWorkspace: {
        const entry = this.host.state().recentWorkspaces?.find((item) => item.id === command.id)
        if (!entry) throw new Error('This recent workspace is no longer in the list.')
        let directory: string
        try {
          directory = await realpath(entry.path)
          if (!(await stat(directory)).isDirectory()) throw new Error('The path is not a folder.')
        } catch (error) {
          throw new Error(
            `This workspace is unavailable: ${entry.path}. ${errorMessage(error)} Remove it from Recent or open another folder.`,
            { cause: error },
          )
        }
        if (pathIdentity(directory) !== pathIdentity(entry.path))
          throw new Error(
            'The recent workspace now points to another directory. Open the intended folder explicitly.',
          )
        await this.openDirectory(directory, 'recent')
        return
      }
      case COMMAND.removeRecentWorkspace: {
        const state = this.host.state()
        if (!state.recentWorkspaces?.some((item) => item.id === command.id))
          throw new Error('This recent workspace is no longer in the list.')
        state.recentWorkspaces = state.recentWorkspaces.filter((item) => item.id !== command.id)
        return
      }
      case COMMAND.selectProject:
        this.host.repositoryProject(command.projectId)
        this.host.state().activeProjectId = command.projectId
        await this.services.sources.scan(this.host.project(command.projectId))
        this.rememberWorkspace(this.host.project(command.projectId))
        return
      case COMMAND.refresh:
        await this.services.sources.scan(this.host.repositoryProject(command.projectId))
        return
    }
  }
}
