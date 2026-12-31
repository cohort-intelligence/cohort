import { createHash } from 'node:crypto'
import { withoutRemovedPlugins } from './plugin-lifecycle'
import { relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  errorMessage,
  teamSchema,
  type PersistentState,
  type Project,
  type TeamDefinition,
  type Plugin,
  type WorkspaceCommand,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { projectDirectory } from '../../shared/project-workspace'
import { isPersonal, workspaceContexts } from '../../shared/personal'
import type { McpIssue, PluginProposal } from '../../shared/conversation-plugins'

import { ToolServices } from '../tools/services'
import { toolProjectId, toolSessionId } from '../storage/paths'
import { TOOL_MODE, TOOL_PERMISSION } from '../../shared/tool-settings'

import { assignPlugins } from '../../shared/agent-settings'

import { SettingsStore } from '../storage/settings-store'
import { type GlobalSettings } from '../../shared/settings'
import {
  mcpPluginSchema,
  PLUGIN_LIBRARY_LIMIT,
  pluginCredentialsSchema,
  pluginEnvironmentNames,
  type PluginCheck,
  type PluginLibraryEntry,
  type PluginTarget,
  type PluginImportResult,
  type SkillImportSource,
  type McpPlugin,
} from '../../shared/plugin-library'
import { PluginLibrary } from '../plugins/plugin-library'
import { inspectSkill } from '../plugins/skill-importer'
import { ToolCapabilityImporter } from '../plugins/tool-capability-importer'
import type { ToolSourceContext, ToolSourceEnvironment } from '../plugins/sources'
import type { ToolImportRequest, ToolImportSelection } from '../../shared/tool-import'
import { redactToolText, withRedactionSecrets } from '../tools/redaction'
import type { HostToolScope } from '../agents/tools/contracts'
import { diagnoseMcpFailure } from '../tools/mcp/failure'
import { pluginProviderId } from '../tools/mcp/plugin-provider'
import { mcpConnectionBinding } from '../plugins/plugin-connection'
import type { PluginUpdateRequest } from '../../shared/plugin-updates'
import { WorkspacePluginConversation, type SetupDraft } from './workspace-plugin-conversation'
import {
  readyMcpCheck,
  updateImpact,
  WorkspacePluginUpdates,
  type ReviewedPluginUpdate,
} from './workspace-plugin-updates'

type PluginLibraryCommand = Extract<
  WorkspaceCommand,
  {
    type:
      | typeof COMMAND.importSkills
      | typeof COMMAND.importToolCapabilities
      | typeof COMMAND.addMcpPlugins
      | typeof COMMAND.useLibraryPlugin
      | typeof COMMAND.useLibraryPlugins
      | typeof COMMAND.useAgentPlugins
      | typeof COMMAND.savePluginCredentials
      | typeof COMMAND.setLibraryPluginEnabled
      | typeof COMMAND.removeLibraryPlugin
      | typeof COMMAND.checkMcpIssue
      | typeof COMMAND.removeMcpIssueCapability
  }
>
const pluginCommands = new Set<WorkspaceCommand['type']>([
  COMMAND.importSkills,
  COMMAND.importToolCapabilities,
  COMMAND.addMcpPlugins,
  COMMAND.useLibraryPlugin,
  COMMAND.useLibraryPlugins,
  COMMAND.useAgentPlugins,
  COMMAND.savePluginCredentials,
  COMMAND.setLibraryPluginEnabled,
  COMMAND.removeLibraryPlugin,
  COMMAND.checkMcpIssue,
  COMMAND.removeMcpIssueCapability,
])
export function isPluginLibraryCommand(command: WorkspaceCommand): command is PluginLibraryCommand {
  return pluginCommands.has(command.type)
}

export function isConversationPluginCommand(command: WorkspaceCommand): boolean {
  return (
    isPluginLibraryCommand(command) &&
    (('setupId' in command && Boolean(command.setupId)) ||
      ('activityId' in command && Boolean(command.activityId)))
  )
}

type PluginCheckInput = { plugin: Plugin; credentials?: Record<string, string> }

export function withLibraryPlugins(team: TeamDefinition, selected: Plugin[]): TeamDefinition {
  const plugins = new Map(team.plugins.map((plugin) => [plugin.id, plugin]))
  for (const plugin of selected) {
    const existing = plugins.get(plugin.id)
    if (existing) {
      if (!existing.enabled)
        throw new Error('This Plugin is disabled in the Team. Enable it in Manage Team first.')
      if (!isDeepStrictEqual(existing, { ...plugin, enabled: true }))
        throw new Error(
          'The Team has a different definition of this Plugin. Review it in Manage Team first.',
        )
    } else plugins.set(plugin.id, { ...plugin, enabled: true })
  }
  return { ...team, plugins: [...plugins.values()] }
}

interface WorkspacePluginsHost {
  requireOpen(): void
  globalError(): string | null
  globalSettings(): GlobalSettings
  setGlobalSettings(settings: GlobalSettings): void
  state(): Pick<
    PersistentState,
    'activeProjectId' | 'projects' | 'personal' | 'discussions' | 'activities'
  >
  publish(): void
  track<T>(work: Promise<T>): Promise<T>
  trackPassiveRead<T>(work: Promise<T>): Promise<T>
  persist(): Promise<void>
  project(id: string): Project
  requireSettings(project: Project): void
  saveTeam(project: Project, team: TeamDefinition, risk: boolean): Promise<void>
}

function draftCheckKey(plugin: McpPlugin, credentials: Record<string, string>): string {
  return createHash('sha256')
    .update(mcpConnectionBinding(plugin))
    .update(JSON.stringify(Object.entries(credentials).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex')
}

export class WorkspacePlugins {
  private readonly pluginChecks = new Map<string, PluginCheck>()
  private readonly checkedDrafts = new Map<string, string>()
  private pluginCredentialNames: Record<string, string[]> = {}
  private pluginMutation = false
  private readonly pluginAbort = new AbortController()
  private readonly toolImports: ToolCapabilityImporter
  private readonly updates: WorkspacePluginUpdates
  private readonly conversation: WorkspacePluginConversation
  private readonly toolScans = new Map<string, AbortController>()
  private lastImport: PluginImportResult | null = null
  constructor(
    private readonly directory: string,
    private readonly settingsStore: SettingsStore,
    private readonly pluginLibrary: PluginLibrary,
    private readonly toolServices: ToolServices,
    private readonly host: WorkspacePluginsHost,
    sourceEnvironment?: ToolSourceEnvironment,
  ) {
    this.toolImports = new ToolCapabilityImporter(
      pluginLibrary.importer,
      pluginLibrary,
      sourceEnvironment,
    )
    this.updates = new WorkspacePluginUpdates(
      pluginLibrary.importer,
      this.toolImports,
      this.pluginAbort.signal,
      (plugin, signal) => this.discoverUpdateConnection(plugin, signal),
    )
    this.conversation = new WorkspacePluginConversation({
      requireOpen: () => this.host.requireOpen(),
      globalSettings: () => this.globalSettings,
      state: () => this.state,
      project: (id) => this.host.project(id),
      publish: () => this.host.publish(),
      persist: () => this.host.persist(),
      saveTeam: (project, team, risk) => this.host.saveTeam(project, team, risk),
      pluginTarget: (target) => this.pluginTarget(target),
      isDraftChecked: (plugin, credentials) =>
        this.checkedDrafts.get(plugin.id) === draftCheckKey(plugin, credentials),
      setPluginCheck: (id, check) => {
        this.pluginChecks.set(id, check)
      },
      discoverPlugin: (input, directory) => this.discoverPlugin(input, directory),
    })
  }
  private get globalSettingsError(): string | null {
    return this.host.globalError()
  }
  private get globalSettings(): GlobalSettings {
    return this.host.globalSettings()
  }
  private set globalSettings(settings: GlobalSettings) {
    this.host.setGlobalSettings(settings)
  }
  private get state() {
    return this.host.state()
  }
  get mutating(): boolean {
    return this.pluginMutation
  }
  get credentialNames(): Record<string, string[]> {
    return this.pluginCredentialNames
  }
  checksSnapshot(): PluginCheck[] {
    return [...this.pluginChecks.values()]
  }
  get importProgress() {
    return this.toolImports.progress
  }
  get importResult() {
    return this.lastImport
  }
  resetMetadata(names: Record<string, string[]>): void {
    this.pluginCredentialNames = names
    this.pluginChecks.clear()
    this.checkedDrafts.clear()
  }
  stop(): void {
    this.pluginAbort.abort()
    this.pluginLibrary.importer.clear()
    for (const controller of this.toolScans.values()) controller.abort()
    this.toolImports.clear()
    this.updates.clear()
  }
  private importProject(projectId?: string): ToolSourceContext['project'] {
    if (!projectId) return undefined
    const project = this.host.project(projectId)
    if (isPersonal(project)) return undefined
    return { directory: projectDirectory(project), root: project.path }
  }
  private requireImportOpen(): void {
    this.host.requireOpen()
    if (this.globalSettingsError) throw new Error(this.globalSettingsError)
  }
  discoverToolImportSources(projectId?: string) {
    this.requireImportOpen()
    return this.host.track(this.toolImports.discover(this.importProject(projectId)))
  }
  registerToolImportSource(selection: ToolImportSelection, path: string) {
    this.requireImportOpen()
    return this.host.track(
      this.toolImports.registerChosenSource(
        selection,
        path,
        this.importProject(selection.projectId),
      ),
    )
  }
  previewToolImport(request: ToolImportRequest) {
    this.requireImportOpen()
    if (this.toolScans.has(request.requestId))
      throw new Error('This source scan is already in progress.')
    const controller = new AbortController()
    this.toolScans.set(request.requestId, controller)
    return this.host.track(
      this.toolImports
        .preview(
          request.sourceIds,
          AbortSignal.any([
            controller.signal,
            this.pluginAbort.signal,
            AbortSignal.timeout(120_000),
          ]),
        )
        .finally(() => this.toolScans.delete(request.requestId)),
    )
  }
  cancelToolImport(requestId: string): void {
    this.host.requireOpen()
    this.toolScans.get(requestId)?.abort()
  }
  discardToolImportPreview(previewId: string): void {
    this.host.requireOpen()
    this.toolImports.discard(previewId)
  }
  previewPluginUpdates(request: PluginUpdateRequest) {
    this.requireImportOpen()
    return this.host.trackPassiveRead(
      this.updates.preview(request, this.globalSettings.plugins, () =>
        workspaceContexts(this.state),
      ),
    )
  }

  cancelPluginUpdate(id: string): void {
    this.updates.cancel(id)
  }

  applyPluginUpdates(id: string) {
    this.requireImportOpen()
    return this.host.track(
      this.changePlugins(() =>
        this.updates.apply(id, (update, signal) => this.applyUpdate(update, signal)),
      ),
    )
  }

  private async discoverUpdateConnection(plugin: McpPlugin, signal: AbortSignal) {
    const credentials = await this.pluginLibrary.environment(plugin.id, plugin)
    return withRedactionSecrets(Object.values(credentials), async () => {
      try {
        const discovery = await this.toolServices.checkPlugin(
          plugin,
          this.directory,
          signal,
          credentials,
          'error',
        )
        return { ...discovery, authorization: draftCheckKey(plugin, credentials) }
      } catch (error) {
        throw new Error(redactToolText(errorMessage(error)))
      }
    })
  }

  private async applyUpdate(update: ReviewedPluginUpdate, signal: AbortSignal): Promise<void> {
    const { previous, next } = update
    const { plugin } = next
    const current = (await this.settingsStore.global()).plugins.find(
      (entry) => entry.plugin.id === plugin.id,
    )
    if (!isDeepStrictEqual(current, previous))
      throw new Error('The saved Plugin changed. Check for updates again.')
    const { key, followers } = updateImpact(previous, workspaceContexts(this.state))
    if (key !== update.impact) throw new Error('Team assignments changed. Check for updates again.')
    const save = async () => {
      for (const project of followers) {
        this.host.requireSettings(project)
        if (isPersonal(project)) continue
        if (!project.settingsHash)
          throw new Error(`Reload Repository settings for ${project.name} first.`)
        await this.settingsStore.verifyRepository(project.id, project.settingsHash)
      }
      signal.throwIfAborted()
      this.globalSettings = await this.pluginLibrary.replace(previous, next)
    }

    if (update.skill) {
      await this.pluginLibrary.importer.replace(previous, update.skill, signal, save)
      this.pluginChecks.set(plugin.id, {
        id: plugin.id,
        status: 'ready',
        message: 'Skill updated. Scripts were not executed.',
        checkedAt: Date.now(),
        tools: [],
      })
    } else if (update.connectionChanged && plugin.type === 'mcp') {
      await this.replaceConnection(plugin, followers, signal, save)
      delete this.pluginCredentialNames[plugin.id]
      this.toolServices.forgetPlugin(plugin.id)
      this.checkedDrafts.delete(plugin.id)
      this.pluginChecks.set(plugin.id, {
        id: plugin.id,
        status: pluginEnvironmentNames(plugin).length ? 'configuration-required' : 'unchecked',
        message:
          'Connection updated. Configure any required values and check the new connection before using it.',
        tools: [],
      })
      if (followers.length) await this.host.persist()
    } else {
      if (update.discovery && plugin.type === 'mcp') {
        const credentials = await this.pluginLibrary.environment(plugin.id, plugin)
        if (draftCheckKey(plugin, credentials) !== update.discovery.authorization)
          throw new Error('MCP credentials changed. Check for updates again.')
      }
      await save()
      if (update.discovery && plugin.type === 'mcp') {
        this.toolServices.rememberPlugin(plugin, update.discovery)
        this.pluginChecks.set(plugin.id, readyMcpCheck(plugin, update.discovery))
      }
    }
  }

  private async replaceConnection(
    plugin: McpPlugin,
    followers: Project[],
    signal: AbortSignal,
    save: () => Promise<void>,
  ): Promise<void> {
    const changed: { project: Project; previous: TeamDefinition }[] = []
    const prefix = `${pluginProviderId(plugin.id)}/`
    try {
      for (const project of followers) {
        signal.throwIfAborted()
        const previous = project.team
        const team = teamSchema.parse({
          ...previous,
          plugins: previous.plugins.map((entry) =>
            entry.id === plugin.id
              ? { ...plugin, name: entry.name, enabled: entry.enabled }
              : entry,
          ),
          ...(previous.tools && {
            tools: {
              ...previous.tools,
              permissions: Object.fromEntries(
                Object.entries(previous.tools.permissions).filter(
                  ([id, mode]) => !id.startsWith(prefix) || mode !== TOOL_PERMISSION.auto,
                ),
              ),
            },
          }),
        })
        await this.host.saveTeam(project, team, true)
        changed.push({ project, previous })
      }
      for (const { project } of changed) await this.revokePlugin(project, plugin.id, signal)
      await save()
    } catch (error) {
      const failures = []
      for (const { project, previous } of changed.reverse()) {
        try {
          await this.host.saveTeam(project, previous, true)
        } catch (rollback) {
          failures.push(`${project.name}: ${errorMessage(rollback)}`)
        }
      }
      if (failures.length)
        throw new Error(
          `${errorMessage(error)} Team rollback failed. Reload and review Repository settings: ${failures.join('; ')}`,
        )
      if (changed.length)
        throw new Error(
          `${errorMessage(error)} The previous connection was restored; tools may need approval again.`,
        )
      throw error
    }
  }
  previewSkills(source: SkillImportSource, setupId?: string) {
    this.host.requireOpen()
    if (this.globalSettingsError) throw new Error(this.globalSettingsError)
    if (setupId) this.conversation.validateSkillPreview(source, setupId)
    return this.host.track(
      this.pluginLibrary.importer.preview(
        source,
        AbortSignal.any([this.pluginAbort.signal, AbortSignal.timeout(120_000)]),
        setupId ? { setupId, library: this.globalSettings.plugins } : undefined,
      ),
    )
  }

  propose(scope: HostToolScope, proposal: PluginProposal) {
    return this.conversation.propose(scope, proposal)
  }

  observeIssue(issue: McpIssue): void {
    this.conversation.observeIssue(issue)
  }

  checkPlugin(input: PluginCheckInput): Promise<PluginCheck> {
    this.host.requireOpen()
    return this.discoverPlugin(input)
  }

  private discoverPlugin(input: PluginCheckInput, directory?: string): Promise<PluginCheck> {
    if (this.globalSettingsError) throw new Error(this.globalSettingsError)
    const plugin = input.plugin.type === 'mcp' ? mcpPluginSchema.parse(input.plugin) : input.plugin
    const unavailable = () =>
      this.globalSettings.removedPlugins?.some(({ id }) => id === plugin.id) ||
      this.globalSettings.plugins.some(
        (entry) => entry.plugin.id === plugin.id && !entry.plugin.enabled,
      )
    if (unavailable()) throw new Error('This Plugin was removed or disabled in the library.')
    const entered = pluginCredentialsSchema.parse(input.credentials ?? {})
    return this.host.track(
      (async () => {
        let credentials = entered
        const signal = AbortSignal.any([this.pluginAbort.signal, AbortSignal.timeout(45_000)])
        let result: PluginCheck
        try {
          if (plugin.type === 'skill') {
            const { version } = await this.toolServices.pluginAccess.read(plugin.id, () =>
              inspectSkill(plugin.directory),
            )
            result = {
              id: plugin.id,
              status: 'ready',
              message: 'Skill files are valid. Scripts were not executed.',
              tools: [],
              checkedAt: Date.now(),
              ...(version ? { version } : {}),
            }
          } else {
            const allowed = new Set(pluginEnvironmentNames(plugin))
            if (Object.keys(entered).some((name) => !allowed.has(name)))
              throw new Error('Credential fields do not match this tool service.')
            credentials = {
              ...(await this.pluginLibrary.environment(plugin.id, plugin)),
              ...entered,
            }
            if (unavailable())
              throw new Error('This Plugin was removed or disabled during the check.')
            result = await withRedactionSecrets(Object.values(credentials), async () => {
              const active = this.state.projects.find(
                (project) => project.id === this.state.activeProjectId,
              )
              const discovery = await this.toolServices.checkPlugin(
                plugin,
                directory ?? (active ? projectDirectory(active) : this.directory),
                signal,
                credentials,
              )
              if (!unavailable()) this.toolServices.rememberPlugin(plugin, discovery)
              return readyMcpCheck(plugin, discovery)
            })
          }
          signal.throwIfAborted()
          const saved = this.globalSettings.plugins.find((entry) => entry.plugin.id === plugin.id)
          if (
            saved &&
            result.version &&
            saved.version !== result.version &&
            !Object.keys(entered).length
          ) {
            const matches =
              saved.plugin.type === 'mcp' && plugin.type === 'mcp'
                ? mcpConnectionBinding(saved.plugin) === mcpConnectionBinding(plugin)
                : saved.plugin.type === 'skill' &&
                  plugin.type === 'skill' &&
                  !relative(saved.plugin.directory, plugin.directory)
            if (matches) {
              this.globalSettings = await this.pluginLibrary.replace(saved, {
                ...saved,
                version: result.version,
              })
            }
          }
        } catch (error) {
          const issue = plugin.type === 'mcp' ? diagnoseMcpFailure(error) : undefined
          const message = withRedactionSecrets(Object.values(credentials), () =>
            redactToolText(errorMessage(error)),
          )
          result = {
            id: plugin.id,
            checkedAt: Date.now(),
            status:
              issue === 'credentials-required' || /Credential fields/i.test(message)
                ? 'configuration-required'
                : /ENOENT|not found|not recognized/i.test(message)
                  ? 'missing-dependency'
                  : 'connection-failed',
            message,
            ...(issue ? { issue } : {}),
            tools: [],
          }
        }
        if (unavailable()) throw new Error('This Plugin was removed or disabled during the check.')
        if (plugin.type === 'mcp') {
          this.checkedDrafts.delete(plugin.id)
          if (result.status === 'ready') {
            if (this.checkedDrafts.size >= PLUGIN_LIBRARY_LIMIT) {
              const oldest = this.checkedDrafts.keys().next()
              if (!oldest.done) this.checkedDrafts.delete(oldest.value)
            }
            this.checkedDrafts.set(plugin.id, draftCheckKey(plugin, entered))
          }
        }
        this.pluginChecks.set(plugin.id, result)
        this.host.publish()
        return result
      })(),
    )
  }

  private async revokePlugin(
    project: Project,
    pluginId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const prefix = `${pluginProviderId(pluginId)}/`
    for (const scope of [
      toolProjectId(project.id),
      ...this.state.discussions
        .filter((d) => d.projectId === project.id)
        .map((d) => toolSessionId(project.id, d.id)),
    ]) {
      signal?.throwIfAborted()
      const grants = await this.toolServices.grants.read(scope)
      await this.toolServices.grants.revokeDenied(
        scope,
        Object.keys(grants.tools).filter((id) => id.startsWith(prefix)),
      )
      await this.toolServices.grants.setMode(scope, TOOL_MODE.manual)
    }
  }

  async resumeCleanup(): Promise<void> {
    for (const { id, pendingSkill } of this.globalSettings.removedPlugins ?? []) {
      if (!pendingSkill) continue
      const idle = this.toolServices.pluginAccess.idle(id)
      const cleanup = async () => {
        try {
          await idle
          await this.pluginLibrary.cleanupSkill(id)
          this.globalSettings = {
            ...this.globalSettings,
            removedPlugins: this.globalSettings.removedPlugins?.map((item) =>
              item.id === id ? { id } : item,
            ),
          }
        } catch (error) {
          console.warn(
            'Removed Skill cleanup failed; will retry at startup.',
            redactToolText(errorMessage(error)),
          )
        }
      }
      if (idle) void this.host.track(cleanup())
      else await cleanup()
    }
  }

  private async refreshPluginLibrary(): Promise<void> {
    this.globalSettings = await this.settingsStore.global()
    this.pluginCredentialNames = await this.pluginLibrary.credentialNames()
  }

  private async changePlugins<T>(change: () => Promise<T>): Promise<T> {
    if (this.globalSettingsError) throw new Error(this.globalSettingsError)
    if (this.pluginMutation)
      throw new Error('A Plugin change is already in progress. Wait before trying again.')
    this.pluginMutation = true
    try {
      return await change()
    } finally {
      this.pluginMutation = false
      this.host.publish()
    }
  }

  private pluginTarget(target: PluginTarget): Project {
    const project = this.host.project(target.projectId)
    this.host.requireSettings(project)
    const member = project.team.members.find((member) => member.id === target.memberId)
    if (!member) throw new Error('The target Agent is no longer in this Team.')
    return project
  }

  private async assignToAgent(plugins: Plugin[], target: PluginTarget): Promise<void> {
    const project = this.pluginTarget(target)
    const team = withLibraryPlugins(project.team, plugins)
    team.members = team.members.map((member) =>
      member.id === target.memberId
        ? assignPlugins(
            team,
            member,
            plugins.map(({ id }) => id),
            true,
          )
        : member,
    )
    await this.host.saveTeam(project, teamSchema.parse(team), true)
  }

  private async importPlugins(
    command: { target?: PluginTarget; requestId?: string; setupEnable?: boolean },
    setup: SetupDraft | undefined,
    checked: boolean,
    install: () => Promise<PluginLibraryEntry[]>,
    verified?: number,
  ): Promise<void> {
    await this.conversation.recordChoice(
      setup?.activity,
      command.setupEnable ? 'add-and-enable' : 'add-to-library',
      async (choice) => {
        const proposal = setup?.pluginSetup.proposal
        const prior =
          proposal?.type === 'skill' && proposal.collection
            ? new Set(this.globalSettings.plugins.map(({ plugin }) => plugin.id))
            : undefined
        const entries = await install()
        const pluginIds = entries.map(({ plugin }) => plugin.id)
        const plugins = entries.map(({ plugin }) => plugin)
        const reused = prior ? pluginIds.filter((id) => prior.has(id)).length : 0
        const memberId = proposal?.memberId
        const enable = Boolean(command.setupEnable)
        this.conversation.recordSetupResult(setup, choice, {
          pluginIds,
          checked,
          enable,
          reused,
          verified,
        })
        if (command.requestId) this.lastImport = { requestId: command.requestId, pluginIds }
        await this.refreshPluginLibrary()
        for (const plugin of plugins)
          if (plugin.type === 'skill' && !prior?.has(plugin.id))
            this.pluginChecks.set(plugin.id, {
              id: plugin.id,
              status: 'ready',
              message: 'Skill imported. Scripts were not executed.',
              tools: [],
              checkedAt: Date.now(),
            })
        if (setup && enable && memberId) {
          const disabled = plugins.find((plugin) => !plugin.enabled)
          if (disabled) throw new Error(`${disabled.name} is disabled in the library.`)
          await this.assignToAgent(plugins, { projectId: setup.activity.projectId, memberId })
          this.conversation.markSetupEnabled(setup, choice)
        } else if (command.target) {
          try {
            await this.assignToAgent(plugins, command.target)
          } catch (error) {
            const label = plugins[0]?.type === 'skill' ? 'Skills' : 'Tool services'
            throw new Error(
              `${label} were added to the library, but Agent assignment failed: ${errorMessage(error)}. Enable them from the library after fixing the Team settings.`,
            )
          }
        }
      },
    )
  }

  async execute(command: PluginLibraryCommand): Promise<void> {
    switch (command.type) {
      case COMMAND.importToolCapabilities:
        await this.changePlugins(async () => {
          try {
            await this.toolImports.commit(
              {
                previewId: command.previewId,
                selected: command.selected,
                copyConfiguredValues: command.copyConfiguredValues,
              },
              AbortSignal.any([this.pluginAbort.signal, AbortSignal.timeout(180_000)]),
              () => this.host.publish(),
            )
          } finally {
            await this.refreshPluginLibrary()
            for (const entry of this.toolImports.progress?.imported ?? [])
              if (entry.kind === 'skill')
                this.pluginChecks.set(entry.pluginId, {
                  id: entry.pluginId,
                  status: 'ready',
                  message: 'Skill imported. Scripts were not executed.',
                  tools: [],
                  checkedAt: Date.now(),
                })
              else {
                const plugin = this.globalSettings.plugins.find(
                  (item) => item.plugin.id === entry.pluginId,
                )?.plugin
                if (plugin?.type === 'mcp') {
                  const missing = pluginEnvironmentNames(plugin).filter(
                    (name) =>
                      !this.pluginCredentialNames[plugin.id]?.includes(name) &&
                      !process.env[plugin.environmentAliases?.[name] ?? name],
                  )
                  this.pluginChecks.set(plugin.id, {
                    id: plugin.id,
                    status: missing.length ? 'configuration-required' : 'unchecked',
                    message: missing.length
                      ? 'Imported definition. Configure required values before checking this service.'
                      : 'Imported definition. Run an explicit connection check before using this service.',
                    tools: [],
                  })
                }
              }
          }
        })
        return
      case COMMAND.importSkills:
        await this.changePlugins(async () => {
          const { setup, collection } = this.conversation.prepareSkillImport(command)
          if (command.target) this.pluginTarget(command.target)
          await this.importPlugins(command, setup, true, () =>
            this.pluginLibrary.importer.install(
              command.previewId,
              command.selected,
              AbortSignal.any([this.pluginAbort.signal, AbortSignal.timeout(180_000)]),
              (entries) => this.pluginLibrary.add(entries),
              collection,
            ),
          )
        })
        return
      case COMMAND.addMcpPlugins:
        await this.changePlugins(async () => {
          const { setup, checked, verified } = this.conversation.prepareMcpImport(command)
          if (command.target) this.pluginTarget(command.target)
          const entries: PluginLibraryEntry[] = command.plugins.map(({ plugin, credentials }) => {
            const version =
              this.checkedDrafts.get(plugin.id) === draftCheckKey(plugin, credentials)
                ? this.pluginChecks.get(plugin.id)?.version
                : undefined
            return {
              plugin,
              source: {
                type: 'manual',
                location: plugin.transport === 'http' ? plugin.url : plugin.command,
              },
              addedAt: Date.now(),
              ...(version ? { version } : {}),
            }
          })
          await this.importPlugins(
            command,
            setup,
            checked,
            async () => {
              await this.pluginLibrary.add(
                entries,
                Object.fromEntries(
                  command.plugins.map(({ plugin, credentials }) => [plugin.id, credentials]),
                ),
              )
              return entries
            },
            verified,
          )
        })
        return
      case COMMAND.useLibraryPlugin:
      case COMMAND.useLibraryPlugins:
      case COMMAND.useAgentPlugins:
        await this.changePlugins(async () => {
          const ids = command.type === COMMAND.useLibraryPlugin ? [command.id] : command.ids
          const setup =
            command.type === COMMAND.useLibraryPlugins
              ? this.conversation.retryEnableSetup(command)
              : undefined
          await this.conversation.recordChoice(setup?.activity, 'retry-enable', async (choice) => {
            const team =
              command.type === COMMAND.useAgentPlugins
                ? this.host.project(command.target.projectId).team
                : undefined
            const plugins = ids.map((id) => {
              const libraryPlugin = this.globalSettings.plugins.find(
                (entry) => entry.plugin.id === id,
              )?.plugin
              if (libraryPlugin) {
                if (!libraryPlugin.enabled)
                  throw new Error(`${libraryPlugin.name} is disabled in the library.`)
                return libraryPlugin
              }
              if (!team) throw new Error('This Plugin no longer exists in the library.')
              const teamPlugin = team.plugins.find((plugin) => plugin.id === id)
              if (!teamPlugin)
                throw new Error('This Plugin no longer exists in the Team or library.')
              return teamPlugin
            })
            await this.assignToAgent(plugins, command.target)
            this.conversation.markSetupEnabled(setup, choice)
          })
        })
        return
      case COMMAND.savePluginCredentials:
        await this.changePlugins(async () => {
          const target = command.activityId
            ? this.conversation.saveCredentialsTarget(
                command.activityId,
                command.id,
                command.expected,
              )
            : undefined
          await this.conversation.recordChoice(
            target?.activity,
            'save-credentials',
            async (choice) => {
              for (const project of workspaceContexts(this.state).filter((project) =>
                project.team.plugins.some((plugin) => plugin.id === command.id),
              ))
                for (const discussion of this.state.discussions.filter(
                  (item) => item.projectId === project.id,
                ))
                  await this.toolServices.grants.setMode(
                    toolSessionId(project.id, discussion.id),
                    'manual',
                  )
              await this.pluginLibrary.saveCredentials(
                command.id,
                command.credentials,
                command.clear,
                command.expected,
              )
              choice.outcome = 'credentials-saved-not-verified'
              this.pluginChecks.delete(command.id)
              this.checkedDrafts.delete(command.id)
              if (!target) {
                await this.refreshPluginLibrary()
                return
              }
              await this.conversation.verifySavedCredentials(target, choice, () =>
                this.refreshPluginLibrary(),
              )
            },
          )
        })
        return
      case COMMAND.checkMcpIssue:
        await this.conversation.checkMcpIssue(command.activityId)
        return
      case COMMAND.removeMcpIssueCapability:
        await this.changePlugins(() =>
          this.conversation.removeMcpIssueCapability(command.activityId),
        )
        return
      case COMMAND.setLibraryPluginEnabled:
        await this.changePlugins(async () => {
          const entry = this.globalSettings.plugins.find(({ plugin }) => plugin.id === command.id)
          if (!entry) throw new Error('This Plugin no longer exists.')
          this.globalSettings = await this.pluginLibrary.replace(entry, {
            ...entry,
            plugin: { ...entry.plugin, enabled: command.enabled },
          })
          this.pluginChecks.delete(command.id)
          this.checkedDrafts.delete(command.id)
          if (!command.enabled) {
            this.toolServices.forgetPlugin(command.id)
            for (const project of workspaceContexts(this.state)) {
              if (project.team.plugins.some(({ id }) => id === command.id))
                await this.revokePlugin(project, command.id)
            }
          }
        })
        return
      case COMMAND.removeLibraryPlugin:
        await this.changePlugins(async () => {
          this.globalSettings = await this.pluginLibrary.remove(command.id)
          this.pluginChecks.delete(command.id)
          this.checkedDrafts.delete(command.id)
          delete this.pluginCredentialNames[command.id]
          this.toolServices.forgetPlugin(command.id)
          this.host.publish()
          const failures: string[] = []
          for (const project of workspaceContexts(this.state)) {
            const team = withoutRemovedPlugins(project.team, this.globalSettings)
            if (team === project.team) continue
            try {
              await this.host.saveTeam(project, team, true)
              await this.revokePlugin(project, command.id)
            } catch (error) {
              failures.push(`${project.name}: ${errorMessage(error)}`)
            }
          }
          await this.resumeCleanup()
          if (failures.length)
            throw new Error(
              `Plugin removed. Reload affected Team settings to finish cleanup: ${failures.join('; ')}`,
            )
        })
        return
    }
  }
}
