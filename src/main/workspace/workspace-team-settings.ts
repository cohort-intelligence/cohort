import {
  errorMessage,
  type Discussion,
  type Project,
  type TeamDefinition,
  type TeamMember,
  type WorkspaceSnapshot,
} from '../../shared/contracts'

import { CONNECTION_STATUS } from '../../shared/runtime-values'

import { effectiveModel, effectivePluginIds, effectiveProvider } from '../../shared/agent-settings'
import { providerDefinition } from '../../shared/provider-runtime'
import { MODEL_PROVIDER, sameProvider } from '../../shared/model-provider'
import { providerModelConnection, type ModelConnection } from '../../shared/model-connections'
import type { ProviderProfile } from '../../shared/provider-profiles'
import { defaultToolSettings } from '../../shared/tool-settings'
import { validateModelConfiguration } from '../agents/configuration/request'
import { toolProjectId, toolSessionId } from '../storage/paths'
import { ToolServices } from '../tools/services'

import { OperationRegistry } from '../agents/operations'

import { SettingsStore, settingsHash } from '../storage/settings-store'
import { isPersonal, normalizePersonalTeam, validatePersonalTeam } from '../../shared/personal'

function activePlugins(team: TeamDefinition): string {
  return JSON.stringify(
    team.plugins
      .filter((plugin) => plugin.enabled)
      .map((plugin) => ({
        plugin,
        members: team.members
          .filter((member) => effectivePluginIds(team, member).has(plugin.id))
          .map((member) => member.id)
          .sort(),
      }))
      .sort((a, b) => a.plugin.id.localeCompare(b.plugin.id)),
  )
}
interface WorkspaceTeamSettingsHost {
  globalError(): string | null
  reconcile(team: TeamDefinition): TeamDefinition
  capabilitiesChanged(): void
  providers(): ProviderProfile[]
  connection(): WorkspaceSnapshot['connection']
  connections(): ModelConnection[]
  discussions(): Discussion[]
  memberBusy(projectId: string, memberId: string, operationId?: string): boolean
}
export class WorkspaceTeamSettings {
  private readonly settingsHashes = new Map<string, string>()
  private readonly teamMutations = new Set<string>()
  constructor(
    private readonly settingsStore: SettingsStore,
    private readonly operations: OperationRegistry,
    private readonly toolServices: ToolServices,
    private readonly host: WorkspaceTeamSettingsHost,
  ) {}
  private get globalSettingsError(): string | null {
    return this.host.globalError()
  }
  private get providers(): ProviderProfile[] {
    return this.host.providers()
  }
  private get connection(): WorkspaceSnapshot['connection'] {
    return this.host.connection()
  }
  loaded(projectId: string): boolean {
    return this.settingsHashes.has(projectId)
  }

  member(project: Project, id: string): TeamMember {
    this.requireSettings(project)
    const member = project.team.members.find((entry) => entry.id === id)
    if (!member) throw new Error('This member is not in the project Team.')
    return member
  }

  coordinator(project: Project): TeamMember {
    const member = project.team.members.find((entry) => entry.id === project.team.coordinatorId)
    if (!member)
      throw new Error(
        'The Team has no coordinator. Define one in Agent Team or ask the coordinator to configure it.',
      )
    return member
  }

  async saveTeam(
    project: Project,
    team: TeamDefinition,
    acknowledgePluginRisk: boolean,
    operationId?: string,
  ): Promise<void> {
    team = this.host.reconcile(team)
    if (isPersonal(project)) validatePersonalTeam(team)
    this.requireSettings(project)
    const previousTeam = project.team
    const nextMemberIds = new Set(team.members.map((member) => member.id))
    const removedRunning = previousTeam.members.find(
      (member) =>
        !nextMemberIds.has(member.id) &&
        (this.host.memberBusy(project.id, member.id, operationId) ||
          [...this.operations.agentLeases()].some(
            (lease) =>
              lease.projectId === project.id &&
              lease.memberId === member.id &&
              lease.operationId !== operationId,
          )),
    )
    if (removedRunning)
      throw new Error(
        `Stop active work for ${removedRunning.name} before removing it from the Team.`,
      )
    if (this.coordinator(project).id !== team.coordinatorId)
      throw new Error('The original Coordinator identity cannot be removed or replaced.')
    if (team.defaults.provider) providerDefinition(team.defaults.provider, this.providers)
    for (const member of team.members) {
      const previous = previousTeam.members.find((entry) => entry.id === member.id)
      const provider = effectiveProvider(team, member)
      if (
        previous &&
        sameProvider(provider, effectiveProvider(previousTeam, previous)) &&
        effectiveModel(team, member) === effectiveModel(previousTeam, previous) &&
        (member.contextTier ?? null) === (previous.contextTier ?? null) &&
        (member.reasoningEffort ?? null) === (previous.reasoningEffort ?? null)
      ) {
        // A retired model on another Agent must not block saving a replacement.
        providerDefinition(provider, this.providers)
      } else {
        this.validateMember(project, team, member)
      }
    }
    if (
      activePlugins(project.team) !== activePlugins(team) &&
      team.plugins.some((plugin) => plugin.enabled) &&
      !acknowledgePluginRisk
    ) {
      throw new Error(
        'Acknowledge Plugin risk before enabling or changing active Plugins: skills and MCP integrations can execute code.',
      )
    }
    const previous = project.team.tools ?? defaultToolSettings()
    const current = team.tools ?? defaultToolSettings()
    const denied = Object.entries(current.permissions)
      .filter(([id, mode]) => mode === 'deny' && previous.permissions[id] !== 'deny')
      .map(([id]) => id)
    for (const id of denied) await this.toolServices.grants.revoke(toolProjectId(project.id), id)
    const toolsChanged =
      activePlugins(project.team) !== activePlugins(team) ||
      JSON.stringify(previous) !== JSON.stringify(current) ||
      JSON.stringify(project.team.members.map((member) => [member.id, member.tools])) !==
        JSON.stringify(team.members.map((member) => [member.id, member.tools]))
    for (const discussion of this.host
      .discussions()
      .filter((item) => item.projectId === project.id)) {
      for (const id of denied)
        await this.toolServices.grants.revoke(toolSessionId(project.id, discussion.id), id)
    }
    if (toolsChanged) await this.resetToolModes(project.id)
    await this.commitTeam(project, team, previousTeam)
  }

  validateMember(
    project: Project,
    team: TeamDefinition,
    member: TeamMember,
    requireModel = false,
  ): void {
    const reference = effectiveProvider(team, member)
    const provider = providerDefinition(reference, this.providers)
    if (
      requireModel ||
      member.reasoningEffort != null ||
      member.contextTier != null ||
      provider.type !== MODEL_PROVIDER.copilot ||
      this.connection.status === CONNECTION_STATUS.ready
    )
      validateModelConfiguration(
        member,
        { ...project, team },
        provider.type === MODEL_PROVIDER.copilot
          ? this.connection.models
          : (providerModelConnection(reference, this.providers, this.host.connections())?.models ??
              []),
        this.providers,
      )
  }

  async resetToolModes(projectId: string): Promise<void> {
    for (const discussion of this.host.discussions().filter((item) => item.projectId === projectId))
      await this.toolServices.grants.setMode(toolSessionId(projectId, discussion.id), 'manual')
  }

  requireSettings(project: Project): void {
    if (this.globalSettingsError) throw new Error(this.globalSettingsError)
    if (project.settingsError) throw new Error(project.settingsError)
    if (this.teamMutations.has(project.id))
      throw new Error('Repository settings are being saved. Wait before starting more work.')
  }

  async loadRepositorySettings(project: Project): Promise<void> {
    try {
      const settings = await this.settingsStore.repository(project.id)
      const hash = settingsHash(settings)
      if (project.settingsHash && project.settingsHash !== hash) {
        await this.toolServices.grants.revoke(toolProjectId(project.id))
        for (const discussion of this.host
          .discussions()
          .filter((item) => item.projectId === project.id)) {
          await this.toolServices.grants.revoke(toolSessionId(project.id, discussion.id))
          await this.toolServices.grants.setMode(toolSessionId(project.id, discussion.id), 'manual')
        }
      }
      project.team = settings.team
      this.settingsHashes.set(project.id, hash)
      project.settingsError = null
      project.settingsHash = hash
      const reconciled = this.host.reconcile(project.team)
      if (reconciled !== project.team) await this.commitTeam(project, reconciled)
      for (const discussion of this.host
        .discussions()
        .filter((item) => item.projectId === project.id))
        if (!project.team.members.some((member) => member.id === discussion.memberId))
          discussion.memberId = this.coordinator(project).id
    } catch (error) {
      project.settingsError = `Repository settings could not be loaded: ${errorMessage(error)}. Fix the file and reload settings; Agents and Team saves are blocked.`
    }
  }

  async commitTeam(
    project: Project,
    team: TeamDefinition,
    previousTeam = project.team,
  ): Promise<void> {
    this.requireSettings(project)
    team = this.host.reconcile(team)
    if (project.team !== previousTeam)
      throw new Error('The Team changed while configuring this Agent. Read it again and retry.')
    if (isPersonal(project)) {
      validatePersonalTeam(team)
      const member = team.members[0]!
      const selected = effectivePluginIds(team, member)
      const normalized = normalizePersonalTeam({
        ...structuredClone(team),
        plugins: structuredClone(team.plugins.filter((plugin) => selected.has(plugin.id))),
        defaults: {
          ...structuredClone(team.defaults),
          plugins: team.defaults.plugins.filter((id) => selected.has(id)),
        },
        members: [
          {
            ...structuredClone(member),
            plugins: [...selected],
            excludedPlugins: [],
          },
        ],
      })
      project.team = normalized
      this.host.capabilitiesChanged()
      return
    }
    const expected = this.settingsHashes.get(project.id)
    if (!expected) throw new Error('Load valid Repository settings before saving the Team.')
    this.teamMutations.add(project.id)
    try {
      const hash = await this.settingsStore.saveRepository(
        project.id,
        { version: 1, team },
        expected,
      )
      this.settingsHashes.set(project.id, hash)
      project.settingsHash = hash
      project.team = structuredClone(team)
      this.host.capabilitiesChanged()
      for (const discussion of this.host
        .discussions()
        .filter((item) => item.projectId === project.id)) {
        if (!project.team.members.some((member) => member.id === discussion.memberId)) {
          discussion.memberId = this.coordinator(project).id
        }
      }
    } finally {
      this.teamMutations.delete(project.id)
    }
  }
}
