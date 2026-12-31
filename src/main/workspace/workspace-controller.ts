import { randomUUID } from 'node:crypto'
import { workspacePluginCheck, withoutRemovedPlugins } from './plugin-lifecycle'
import { mkdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Attachment, FileSelection, ImageUpload } from '../../shared/attachments'
import { COMMAND } from '../../shared/command-types'
import {
  commandSchema,
  errorMessage,
  type Activity,
  type Discussion,
  type PersistentState,
  type Plugin,
  type Project,
  type TeamDefinition,
  type WorkspaceCommand,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import type { ImagePreviewScope, ImageReference } from '../../shared/image-preview'
import { nextTimelineSequence } from '../../shared/conversation-timeline'
import {
  type WorkbenchContext,
  type WorkbenchFile,
  type WorkbenchScope,
} from '../../shared/workbench'
import { ACTIVITY_STATUS, CONNECTION_STATUS } from '../../shared/runtime-values'
import { COORDINATOR_ID } from '../../shared/team-values'
import type { Harness } from '../agents/interfaces/invocation'
import { cleanupStaleRuntimeDirectories } from '../agents/runtime/cleanup'
import { createAgentHarness } from '../agents/runtime-factory'
import { approvalActivity } from '../approvals/approval-activity'
import { ApprovalBroker } from '../approvals/approval-broker'
import { toolProjectId, toolSessionId } from '../storage/paths'
import { ToolServices } from '../tools/services'
import type { AppUpdateService } from '../updates/app-updates'
import { WorkspaceAttachments } from './workspace-attachments'
import { WorkspaceExecution } from './workspace-execution'
import {
  isConversationPluginCommand,
  isPluginLibraryCommand,
  WorkspacePlugins,
} from './workspace-plugins'
import { isProjectWorkspaceCommand, WorkspaceProjects } from './workspace-projects'
import {
  isConversationRecordCommand,
  performConversationRecordCommand,
} from './workspace-record-commands'
import { WorkspaceSources } from './workspace-sources'
import { WorkspaceTeamSettings } from './workspace-team-settings'
import { WorkspaceAgentSetup } from './workspace-agent-setup'
import { WorkspaceModels } from './workspace-models'
import { WorkspaceWorkbench } from './workspace-workbench'

import { type ModelProvider, type NativeModelProviderKind } from '../../shared/model-provider'
import type { ModelAccountAdapter } from '../providers/model-accounts'
import { type PluginCheck, type SkillImportSource } from '../../shared/plugin-library'
import type { ProviderProfile, ProviderProfileInput } from '../../shared/provider-profiles'
import { defaultGlobalSettings, type GlobalSettings } from '../../shared/settings'
import { OperationRegistry } from '../agents/operations'
import { ProviderStore } from '../providers/store'
import { SettingsStore } from '../storage/settings-store'
import { AttachmentStore } from './attachment-store'
import type { CreateThumbnail } from './image-preview'
import { emptyState, WorkspaceStore } from './store'

import { PluginLibrary } from '../plugins/plugin-library'
import type { ToolSourceEnvironment } from '../plugins/sources'
import type { ToolImportRequest, ToolImportSelection } from '../../shared/tool-import'
import type { PluginUpdateRequest } from '../../shared/plugin-updates'
import type { GitDiff, GitMutation, GitSelection, GitSnapshot } from '../../shared/git-diffs'
import {
  isPersonal,
  normalizePersonalTeam,
  PERSONAL_SPACE_ID,
  personalProject,
  workspaceContexts,
} from '../../shared/personal'

const SAVE_DELAY_MS = 50

export class WorkspaceController {
  private readonly pluginWorkflows: WorkspacePlugins

  private readonly teamSettings: WorkspaceTeamSettings
  private readonly agentSetup: WorkspaceAgentSetup
  private readonly attachments: WorkspaceAttachments
  private readonly projects: WorkspaceProjects

  private readonly sources: WorkspaceSources
  private readonly execution: WorkspaceExecution

  private readonly directory: string
  private readonly store: WorkspaceStore
  private readonly harness: Harness
  private readonly toolServices: ToolServices
  private readonly attachmentStore: AttachmentStore
  private readonly providerStore: ProviderStore
  private readonly models: WorkspaceModels
  private readonly workbench: WorkspaceWorkbench
  private readonly passiveReads = new Set<Promise<unknown>>()
  private readonly imagePreviewAbort = new AbortController()
  private readonly unsubscribeUpdates?: () => void
  private readonly settingsStore: SettingsStore
  private readonly pluginLibrary: PluginLibrary
  private globalSettings: GlobalSettings = defaultGlobalSettings()
  private globalSettingsError: string | null = null
  private providers: ProviderProfile[] = []
  private state: PersistentState = emptyState()
  private storageError: string | null = null
  private loadFailed = false
  private initialized = false
  private initializing: Promise<WorkspaceSnapshot> | null = null
  private closing = false
  private shutdownPromise: Promise<void> | null = null
  private readonly listeners = new Set<(snapshot: WorkspaceSnapshot) => void>()
  private readonly approvals: ApprovalBroker
  private readonly operations: OperationRegistry
  private readonly requests = new Set<Promise<unknown>>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private runtimeTimer: ReturnType<typeof setTimeout> | null = null
  private canonicalDataDirectory: string | undefined

  constructor(
    directory: string,
    harness?: Harness,
    providers?: ProviderStore,
    plugins?: PluginLibrary,
    toolImportEnvironment?: ToolSourceEnvironment,
    modelAccountAdapters?: Record<NativeModelProviderKind, ModelAccountAdapter>,
    private readonly appUpdates?: AppUpdateService,
  ) {
    this.directory = resolve(directory)
    this.store = new WorkspaceStore(this.directory)
    this.attachmentStore = new AttachmentStore(this.directory)
    this.settingsStore =
      providers?.settingsStore ?? plugins?.settingsStore ?? new SettingsStore(this.directory)
    this.pluginLibrary = plugins ?? new PluginLibrary(this.directory, this.settingsStore)
    this.toolServices = new ToolServices(this.directory, {
      pluginCredentials: (plugin) => this.pluginLibrary.environment(plugin.id, plugin),
      pluginCheck: (projectId, memberId) =>
        workspacePluginCheck(
          () => this.globalSettings,
          () => workspaceContexts(this.state).find((project) => project.id === projectId),
          memberId,
        ),
    })
    this.providerStore =
      providers ??
      new ProviderStore(join(this.directory, 'providers'), undefined, this.settingsStore)
    this.harness =
      harness ?? createAgentHarness(this.directory, this.toolServices, this.providerStore)
    this.models = new WorkspaceModels(
      this.directory,
      this.harness,
      this.providerStore,
      {
        requireOpen: () => this.requireOpen(),
        hasActiveWork: () => this.hasActiveWork(),
        closing: () => this.closing,
        profiles: () => this.providers,
        reloadProviders: async () => {
          this.providers = await this.providerStore.list()
          this.globalSettings = await this.settingsStore.global()
          this.globalSettingsError = null
        },
        snapshot: () => this.snapshot(),
        publish: () => this.publish(),
        track: (work) => this.track(work),
        trackPassiveRead: (work) => this.trackPassiveRead(work),
      },
      modelAccountAdapters,
    )
    this.operations = new OperationRegistry({
      requireOpen: () => this.requireOpen(),
      storageError: () => this.storageError,
      runtimeChanged: () => this.runtimeChanged(),
    })
    this.approvals = new ApprovalBroker(
      (operationId) => this.operations.has(operationId) && !this.closing,
      () => this.publish(),
      (operationId, memberId, runId) =>
        this.operations.observeActivity(operationId, memberId, runId),
      (approval, outcome, answer, decision) => {
        const entry = approvalActivity(approval, outcome, answer, decision)
        this.activity(
          approval.projectId,
          approval.discussionId,
          approval.runId,
          approval.memberId,
          entry.label,
          entry.detail,
          entry.status,
          { kind: entry.kind },
        )
      },
    )

    this.sources = new WorkspaceSources({
      dataDirectory: () => this.canonicalDataDirectory ?? this.directory,
      operations: this.operations,
      project: (id) => this.project(id),
    })

    this.workbench = new WorkspaceWorkbench(this.sources, {
      requireOpen: () => this.requireOpen(),
      project: (id) => this.project(id),
      repositoryProject: (id) => this.repositoryProject(id),
      publish: () => this.publish(),
      track: (work) => this.track(work),
      trackPassiveRead: (work) => this.trackPassiveRead(work),
    })

    this.teamSettings = new WorkspaceTeamSettings(
      this.settingsStore,
      this.operations,
      this.toolServices,
      {
        globalError: () => this.globalSettingsError,
        reconcile: (team) => withoutRemovedPlugins(team, this.globalSettings),
        capabilitiesChanged: () => this.capabilitiesChanged(),
        providers: () => this.providers,
        connection: () => this.models.connection,
        connections: () => this.models.connections(),
        discussions: () => this.state.discussions,
        memberBusy: (projectId, memberId, operationId) =>
          [...this.operations.values()].some(
            (operation) =>
              operation.projectId === projectId &&
              operation.id !== operationId &&
              operation.memberId === memberId,
          ),
      },
    )

    this.agentSetup = new WorkspaceAgentSetup(this.teamSettings, this.operations, {
      library: () => this.globalSettings.plugins,
      templates: () => this.globalSettings.agentTemplates,
      checks: () => this.pluginWorkflows.checksSnapshot(),
      credentialNames: () => this.pluginWorkflows.credentialNames,
      providers: () => this.providers,
      connections: () => this.models.connections(),
    })

    this.execution = new WorkspaceExecution(
      {
        directory: this.directory,
        harness: this.harness,
        operations: this.operations,
        approvals: this.approvals,
        sources: this.sources,
        teamSettings: this.teamSettings,
        agentSetup: this.agentSetup,
        attachmentStore: this.attachmentStore,
        toolServices: this.toolServices,
      },
      {
        state: () => this.state,
        project: (id) => this.project(id),
        discussion: (id) => this.discussion(id),
        closing: () => this.closing,
        storageError: () => this.storageError,
        connect: () => this.connect(),
        activity: (...args) => this.activity(...args),
        changed: (streaming) => this.changed(streaming),
        publish: () => this.publish(),
        persist: () => this.persist(),
        proposePluginSetup: (...args) => this.pluginWorkflows.propose(...args),
        observeMcpIssue: (issue) => this.pluginWorkflows.observeIssue(issue),
        track: (work) => this.track(work),
      },
    )

    this.attachments = new WorkspaceAttachments(
      this.attachmentStore,
      {
        requireOpen: () => this.requireOpen(),
        discussion: (id) => this.discussion(id),
        project: (id) => this.project(id),
      },
      this.toolServices.sessionFiles.paths,
    )

    this.projects = new WorkspaceProjects(
      {
        store: this.store,
        settingsStore: this.settingsStore,
        providerStore: this.providerStore,
        toolServices: this.toolServices,
        sources: this.sources,
        teamSettings: this.teamSettings,
      },
      {
        requireOpen: () => this.requireOpen(),
        state: () => this.state,
        project: (id) => this.project(id),
        repositoryProject: (id) => this.repositoryProject(id),
        teamIdle: (projectId, operationId) => this.teamIdle(projectId, operationId),
        globalSettingsError: () => this.globalSettingsError,
        setGlobalSettings: (settings) => {
          this.globalSettings = settings
        },
        loadGlobalSettings: () => this.loadGlobalSettings(),
        changeProviders: (change) => this.changeProviders(change),
        invalidateProviderModels: (id) => this.invalidateProviderModels(id),
        persist: () => this.persist(),
        snapshot: () => this.snapshot(),
        track: (work) => this.track(work),
      },
    )

    this.pluginWorkflows = new WorkspacePlugins(
      this.directory,
      this.settingsStore,
      this.pluginLibrary,
      this.toolServices,
      {
        requireOpen: () => this.requireOpen(),
        globalError: () => this.globalSettingsError,
        globalSettings: () => this.globalSettings,
        setGlobalSettings: (settings) => {
          this.globalSettings = settings
          this.capabilitiesChanged()
        },
        state: () => this.state,
        publish: () => this.publish(),
        track: (work) => this.track(work),
        trackPassiveRead: (work) => this.trackPassiveRead(work),
        persist: () => this.persist(),
        project: (id) => this.project(id),
        requireSettings: (project) => this.teamSettings.requireSettings(project),
        saveTeam: (project, team, risk) => this.teamSettings.saveTeam(project, team, risk),
      },
      toolImportEnvironment,
    )
    this.unsubscribeUpdates = this.appUpdates?.subscribe(() => {
      if (!this.closing) this.publish()
    })
  }

  importSelectedFiles(
    discussionId: string,
    paths: string[],
    kind: 'context' | 'images',
  ): Promise<FileSelection> {
    return this.attachments.importSelectedFiles(discussionId, paths, kind)
  }

  importImages(discussionId: string, files: ImageUpload[]): Promise<Attachment[]> {
    return this.attachments.importImages(discussionId, files)
  }

  readAttachment(discussionId: string, attachmentId: string) {
    return this.attachments.readAttachment(discussionId, attachmentId)
  }

  readImagePreview(
    scope: ImagePreviewScope,
    reference: ImageReference,
    includeOriginal: boolean,
    createThumbnail: CreateThumbnail,
  ) {
    return this.trackPassiveRead(
      this.attachments.readImagePreview(
        scope,
        reference,
        includeOriginal,
        createThumbnail,
        this.imagePreviewAbort.signal,
      ),
    )
  }

  snapshot(): WorkspaceSnapshot {
    return structuredClone({
      ...this.state,
      projects: this.state.projects.map((project) => ({
        ...project,
        settingsPath: this.settingsStore.paths.team(project.id),
      })),
      approvals: this.approvals.snapshot(),
      agentRuns: this.operations.agentRuns(),
      storageError: this.storageError,
      connection: this.models.connection,
      modelConnections: this.models.connections(),
      toolCatalog: this.toolServices.catalog(),
      toolPolicies: [
        ...workspaceContexts(this.state).map((project) => ({
          projectId: project.id,
          discussionId: null,
          ...this.toolServices.grants.snapshot(toolProjectId(project.id)),
        })),
        ...this.state.discussions.map((discussion) => ({
          projectId: discussion.projectId,
          discussionId: discussion.id,
          ...this.toolServices.grants.snapshot(toolSessionId(discussion.projectId, discussion.id)),
        })),
      ],
      providers: this.providers,
      pluginChecks: this.pluginWorkflows.checksSnapshot(),
      pluginCredentialNames: this.pluginWorkflows.credentialNames,
      toolImportProgress: this.pluginWorkflows.importProgress,
      pluginImportResult: this.pluginWorkflows.importResult,
      settings: {
        global: this.globalSettings,
        globalPath: this.settingsStore.globalPath,
        globalError: this.globalSettingsError,
      },
      ...(this.appUpdates && { appInfo: this.appUpdates.info, update: this.appUpdates.snapshot() }),
    })
  }

  subscribe(listener: (snapshot: WorkspaceSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(): void {
    if (this.runtimeTimer) clearTimeout(this.runtimeTimer)
    this.runtimeTimer = null
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot())
      } catch (error) {
        console.error('Workspace subscriber failed:', error)
      }
    }
  }

  private runtimeChanged(): void {
    if (this.runtimeTimer) return
    this.runtimeTimer = setTimeout(() => {
      this.runtimeTimer = null
      this.publish()
    }, 100)
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    const tracked = promise.finally(() => {
      this.requests.delete(tracked)
    })
    this.requests.add(tracked)
    return tracked
  }

  private async persist(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.publish()
    if (this.loadFailed) return
    try {
      await this.store.save(this.state)
      if (this.storageError) {
        this.storageError = null
        this.publish()
      }
    } catch (error) {
      this.storageError = `Unable to save workspace: ${errorMessage(error)}`
      this.publish()
    }
  }

  private changed(streaming = false): void {
    if (!streaming) this.publish()
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null
        void this.track(this.persist())
      }, SAVE_DELAY_MS)
    }
  }

  private requireOpen(): void {
    if (this.closing) throw new Error('The workspace is shutting down.')
    if (!this.initialized) throw new Error('Initialize the workspace first.')
    if (this.loadFailed)
      throw new Error(this.storageError ?? 'Workspace state could not be loaded.')
    if (this.models.mutating)
      throw new Error(
        'Provider configuration is changing. Wait for it to finish before starting more work.',
      )
    if (this.pluginWorkflows.mutating)
      throw new Error(
        'Plugin configuration is changing. Wait for it to finish before starting more work.',
      )
  }

  initialize(): Promise<WorkspaceSnapshot> {
    if (this.initializing) return this.initializing
    if (this.initialized) return Promise.resolve(this.snapshot())
    this.initializing = this.track(
      (async () => {
        await cleanupStaleRuntimeDirectories(this.directory)
        try {
          this.state = await this.store.load()
          this.canonicalDataDirectory = await realpath(this.directory)
          const personalAgent = this.state.personal?.team
          this.state.personal = personalProject(join(this.directory, 'scratch', 'personal'))
          if (personalAgent) this.state.personal.team = normalizePersonalTeam(personalAgent)
          await mkdir(this.state.personal.path, { recursive: true, mode: 0o700 })
          if (!this.state.recentWorkspaces) {
            this.state.recentWorkspaces = []
            for (const project of this.state.projects)
              this.projects.rememberWorkspace(project, project.lastOpenedAt)
          }
          await Promise.all([
            ...workspaceContexts(this.state).map((project) =>
              this.toolServices.grants.read(toolProjectId(project.id)),
            ),
            ...this.state.discussions.map((discussion) =>
              this.toolServices.grants.read(toolSessionId(discussion.projectId, discussion.id)),
            ),
          ])
        } catch (error) {
          this.loadFailed = true
          this.storageError = `Unable to load workspace: ${errorMessage(error)}`
        }
        this.initialized = true
        if (!this.loadFailed) {
          await this.loadGlobalSettings()
          if (!this.globalSettingsError) {
            if (this.state.personal)
              this.state.personal.team = withoutRemovedPlugins(
                this.state.personal.team,
                this.globalSettings,
              )
            await this.pluginWorkflows.resumeCleanup()
          }
          await Promise.all(
            this.state.projects.map((project) => this.teamSettings.loadRepositorySettings(project)),
          )
          await Promise.all(
            this.state.projects
              .filter((project) => project.id === this.state.activeProjectId)
              .map((project) => this.sources.scan(project)),
          )
          await this.persist()
          if (
            this.appUpdates &&
            !this.closing &&
            !this.globalSettingsError &&
            this.globalSettings.checkForUpdatesOnStartup &&
            process.env.COHORT_DISABLE_UPDATE_CHECK !== '1'
          )
            void this.trackPassiveRead(this.appUpdates.check({ silent: true }))
        }
        this.publish()
        return this.snapshot()
      })(),
    )
    return this.initializing
  }

  async checkForUpdates(): Promise<WorkspaceSnapshot> {
    this.requireOpen()
    if (this.appUpdates) await this.trackPassiveRead(this.appUpdates.check({ silent: false }))
    return this.snapshot()
  }

  private project(id: string): Project {
    const project =
      id === PERSONAL_SPACE_ID
        ? this.state.personal
        : this.state.projects.find((entry) => entry.id === id)
    if (!project) throw new Error('Unknown project.')
    return project
  }

  private repositoryProject(id: string): Project {
    const project = this.project(id)
    if (isPersonal(project))
      throw new Error('Open a folder or worktree to use project files and Git.')
    return project
  }

  private discussion(id: string): Discussion {
    const discussion = this.state.discussions.find((entry) => entry.id === id)
    if (!discussion) throw new Error('Unknown discussion.')
    return discussion
  }

  private teamIdle(projectId: string, operationId?: string): void {
    if (
      [...this.operations.values()].some(
        (operation) => operation.projectId === projectId && operation.id !== operationId,
      )
    ) {
      throw new Error('Stop other active project work before changing the Team.')
    }
  }

  private capabilitiesChanged(): void {
    this.toolServices.pluginAccess.changed()
    this.approvals.cancelUnavailable()
  }

  private async loadGlobalSettings(): Promise<void> {
    try {
      const settings = await this.settingsStore.initializeGlobal()
      const providers = await this.providerStore.list()
      const credentialNames = await this.pluginLibrary.credentialNames()
      for (const profile of this.providers) this.invalidateProviderModels(profile.id)
      this.globalSettings = settings
      this.capabilitiesChanged()
      this.providers = providers
      this.pluginWorkflows.resetMetadata(credentialNames)
      this.globalSettingsError = null
    } catch (error) {
      this.globalSettingsError = `Global settings could not be loaded: ${errorMessage(error)}. Fix the file and reload settings before using Agents or saving configuration.`
    }
  }

  openProject(path: string, exactWorkspace = false): Promise<WorkspaceSnapshot> {
    return this.projects.openProject(path, exactWorkspace)
  }

  connect(): Promise<WorkspaceSnapshot> {
    return this.models.connect()
  }

  checkModelConnections(): Promise<WorkspaceSnapshot> {
    return this.models.checkModelConnections()
  }

  listProviderModels(reference: ModelProvider): Promise<WorkspaceSnapshot> {
    return this.models.listProviderModels(reference)
  }

  saveProvider(input: ProviderProfileInput) {
    return this.track(
      this.changeProviders(async () => {
        const saved = await this.providerStore.save(input)
        this.invalidateProviderModels(saved.id)
        return saved
      }).then((profile) => ({ profile, snapshot: this.snapshot() })),
    )
  }

  private invalidateProviderModels(id: string): void {
    return this.models.invalidateProviderModels(id)
  }

  startModelLogin(
    provider: NativeModelProviderKind,
    openUrl: (url: string) => Promise<void>,
  ): WorkspaceSnapshot {
    return this.models.startModelLogin(provider, openUrl)
  }

  cancelModelLogin(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot> {
    return this.models.cancelModelLogin(provider)
  }

  signOutModel(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot> {
    return this.models.signOutModel(provider)
  }

  team(projectId: string): TeamDefinition {
    return structuredClone(this.project(projectId).team)
  }

  private async changeProviders<T>(change: () => Promise<T>): Promise<T> {
    return this.models.changeProviders(change)
  }

  previewSkills(source: SkillImportSource, setupId?: string) {
    return this.pluginWorkflows.previewSkills(source, setupId)
  }
  discoverToolImportSources(projectId?: string) {
    return this.pluginWorkflows.discoverToolImportSources(projectId)
  }
  registerToolImportSource(selection: ToolImportSelection, path: string) {
    return this.pluginWorkflows.registerToolImportSource(selection, path)
  }
  previewToolImport(request: ToolImportRequest) {
    return this.pluginWorkflows.previewToolImport(request)
  }
  cancelToolImport(requestId: string): void {
    this.pluginWorkflows.cancelToolImport(requestId)
  }
  discardToolImportPreview(previewId: string): void {
    this.pluginWorkflows.discardToolImportPreview(previewId)
  }
  previewPluginUpdates(request: PluginUpdateRequest) {
    return this.pluginWorkflows.previewPluginUpdates(request)
  }
  cancelPluginUpdate(id: string): void {
    this.pluginWorkflows.cancelPluginUpdate(id)
  }
  applyPluginUpdates(id: string) {
    return this.pluginWorkflows.applyPluginUpdates(id)
  }
  checkPlugin(input: {
    plugin: Plugin
    credentials?: Record<string, string>
  }): Promise<PluginCheck> {
    return this.pluginWorkflows.checkPlugin(input)
  }

  workbenchContext(projectId: string): Promise<WorkbenchContext> {
    return this.workbench.workbenchContext(projectId)
  }

  async resolveWorkbenchScope(scope: WorkbenchScope): Promise<WorkbenchContext> {
    return this.workbench.resolveWorkbenchScope(scope)
  }

  async resolveTerminalScope(scope: WorkbenchScope): Promise<WorkbenchContext> {
    return this.workbench.resolveTerminalScope(scope)
  }

  readWorkbenchFile(scope: WorkbenchScope, path: string): Promise<WorkbenchFile> {
    return this.workbench.readWorkbenchFile(scope, path)
  }

  private trackPassiveRead<T>(work: Promise<T>): Promise<T> {
    const request = this.track(work.finally(() => this.passiveReads.delete(request)))
    this.passiveReads.add(request)
    return request
  }

  gitStatus(scope: WorkbenchScope): Promise<GitSnapshot> {
    return this.workbench.gitStatus(scope)
  }

  gitDiff(scope: WorkbenchScope, selection: GitSelection, revision: string): Promise<GitDiff> {
    return this.workbench.gitDiff(scope, selection, revision)
  }

  mutateGit(scope: WorkbenchScope, mutation: GitMutation): Promise<void> {
    return this.workbench.mutateGit(scope, mutation)
  }

  gitRemoteTargets(...args: Parameters<WorkspaceWorkbench['gitRemoteTargets']>) {
    return this.workbench.gitRemoteTargets(...args)
  }

  gitSendBranch(...args: Parameters<WorkspaceWorkbench['gitSendBranch']>) {
    return this.workbench.gitSendBranch(...args)
  }

  gitUpdateUpstream(...args: Parameters<WorkspaceWorkbench['gitUpdateUpstream']>) {
    return this.workbench.gitUpdateUpstream(...args)
  }

  hasActiveWork(): boolean {
    return (
      this.operations.size > 0 ||
      this.approvals.size > 0 ||
      [...this.requests].some((request) => !this.passiveReads.has(request))
    )
  }

  private busyDiscussion(discussion: Discussion): void {
    if (
      [...this.operations.values()].some((operation) => operation.discussionId === discussion.id)
    ) {
      throw new Error('Stop the active work in this discussion before changing its configuration.')
    }
  }

  private activity(
    projectId: string,
    discussionId: string,
    runId: string | null,
    memberId: string,
    label: string,
    detail: string,
    status: Activity['status'] = ACTIVITY_STATUS.complete,
    metadata?: Pick<Activity, 'kind' | 'agentCreation' | 'agentUpdate' | 'templateMemberId'>,
  ): void {
    const discussionMessages =
      this.state.discussions.find((discussion) => discussion.id === discussionId)?.messages ?? []
    this.state.activities.push({
      id: randomUUID(),
      projectId,
      discussionId,
      runId,
      memberId,
      label,
      detail,
      status,
      ...metadata,
      createdAt: Date.now(),
      sequence: nextTimelineSequence(discussionMessages, this.state.activities),
    })
    this.changed()
  }

  command(input: WorkspaceCommand): Promise<WorkspaceSnapshot> {
    this.requireOpen()
    const command = commandSchema.parse(input)
    return this.track(
      (async () => {
        try {
          await this.perform(command)
        } catch (error) {
          const discussion =
            'discussionId' in command && command.discussionId
              ? this.state.discussions.find((item) => item.id === command.discussionId)
              : null
          const projectId =
            discussion?.projectId ??
            ('projectId' in command ? command.projectId : this.state.activeProjectId)
          if (
            discussion &&
            (command.type === COMMAND.send || command.type === COMMAND.compactDiscussion)
          )
            discussion.error = errorMessage(error)
          if (projectId && !isConversationPluginCommand(command)) {
            this.activity(
              projectId,
              discussion?.id ?? `project:${projectId}`,
              null,
              discussion?.memberId ??
                this.state.projects.find((item) => item.id === projectId)?.team.coordinatorId ??
                COORDINATOR_ID,
              `${command.type} failed`,
              errorMessage(error),
              ACTIVITY_STATUS.failed,
            )
          }
          await this.persist()
          throw error
        }
        await this.persist()
        return this.snapshot()
      })(),
    )
  }

  private async perform(command: WorkspaceCommand): Promise<void> {
    if (isPluginLibraryCommand(command)) {
      await this.pluginWorkflows.execute(command)
      return
    }
    if (isConversationRecordCommand(command)) {
      await performConversationRecordCommand(command, {
        state: () => this.state,
        project: (id) => this.project(id),
        discussion: (id) => this.discussion(id),
        member: (project, id) => this.teamSettings.member(project, id),
        coordinator: (project) => this.teamSettings.coordinator(project),
        busyDiscussion: (discussion) => this.busyDiscussion(discussion),
        activity: (...args) => this.activity(...args),
        attachments: this.attachmentStore,
        grants: this.toolServices.grants,
        approvals: this.approvals,
        persist: () => this.persist(),
        removeSession: (projectId, discussionId) =>
          this.store.removeSession(projectId, discussionId),
      })
      return
    }

    if (isProjectWorkspaceCommand(command)) {
      await this.projects.execute(command)
      return
    }

    switch (command.type) {
      case COMMAND.saveTeam: {
        const project = this.project(command.projectId)
        await this.teamSettings.saveTeam(
          project,
          command.team,
          command.acknowledgePluginRisk ?? false,
        )
        return
      }
      case COMMAND.createAgent:
        await this.agentSetup.createAgentForUser(
          this.repositoryProject(command.projectId),
          command.agent,
        )
        return

      case COMMAND.send:
        await this.execution.send(
          this.discussion(command.discussionId),
          command.content,
          command.memberId,
          command.attachmentIds,
          command.submissionId,
          command.skillId,
        )
        return
      case COMMAND.compactDiscussion:
        await this.execution.compactDiscussion(
          this.discussion(command.discussionId),
          command.memberId,
          command.focus,
        )
        return
      case COMMAND.stopDiscussion: {
        this.execution.stopDiscussion(this.discussion(command.discussionId), command.memberId)
        return
      }

      case COMMAND.runCheck: {
        const discussion = this.discussion(command.discussionId)
        if (discussion.archived) throw new Error('Archived discussions are read-only records.')
        const project = this.repositoryProject(discussion.projectId)
        const member = this.teamSettings.coordinator(project)
        await this.execution.send(
          discussion,
          `Run the existing project check "${command.name}" with run_project_check and report its actual result. Do not edit source files.`,
          member.id,
        )
        return
      }
      case COMMAND.respond: {
        await this.approvals.respond(
          command.approvalId,
          command.approved,
          command.answer,
          command.scope,
        )
        await this.approvals.reconsider()
        return
      }
    }
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.closing = true
    this.imagePreviewAbort.abort()
    this.appUpdates?.stop()
    this.unsubscribeUpdates?.()
    const stoppingAccounts = this.models.stop()
    this.pluginWorkflows.stop()
    this.shutdownPromise = (async () => {
      for (const operation of this.operations.values()) this.execution.stopOperation(operation)
      const errors: string[] = []
      try {
        await stoppingAccounts
      } catch (error) {
        errors.push(errorMessage(error))
      }
      while (this.operations.size || this.requests.size) {
        await Promise.allSettled([
          ...[...this.operations.values()].map((operation) => operation.promise),
          ...this.requests,
        ])
      }
      try {
        await this.harness.stop()
      } catch (error) {
        errors.push(errorMessage(error))
      }
      try {
        await this.toolServices.stop()
      } catch (error) {
        errors.push(errorMessage(error))
      }
      if (errors.length) {
        this.models.connection = {
          ...this.models.connection,
          status: CONNECTION_STATUS.error,
          authenticated: false,
          error: `Shutdown failed: ${errors.join('\n')}`,
        }
        for (const project of this.state.projects) {
          this.activity(
            project.id,
            `project:${project.id}`,
            null,
            project.team.coordinatorId,
            'Shutdown failed',
            this.models.connection.error!,
            ACTIVITY_STATUS.failed,
          )
        }
      } else {
        this.models.connection = {
          ...this.models.connection,
          status: CONNECTION_STATUS.disconnected,
          authenticated: false,
          error: null,
        }
      }
      this.approvals.shutdown()
      await this.persist()
      if (errors.length) throw new Error(this.models.connection.error!)
    })().catch((error: unknown) => {
      this.shutdownPromise = null
      throw error
    })
    return this.shutdownPromise
  }
}
