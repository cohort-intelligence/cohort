import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  AgentCapability,
  AgentCapabilityCatalogue,
  AgentCapabilityQuery,
  AgentConfigurationResult,
  AgentRemovalResult,
  AddLibraryAgentInput,
  CreateAgentInput,
  CreateUserAgentInput,
  UpdateAgentInput,
} from '../../shared/agent-setup'
import {
  effectiveAgentTools,
  effectiveModel,
  effectivePluginIds,
  effectiveProvider,
} from '../../shared/agent-settings'
import {
  teamSchema,
  type Plugin,
  type Project,
  type ReasoningEffort,
  type TeamMember,
} from '../../shared/contracts'
import {
  catalogModel,
  isModelConnected,
  providerModelConnection,
} from '../../shared/model-connections'
import {
  isNativeAccountProvider,
  MODEL_PROVIDER,
  sameProvider,
  type ModelProvider,
} from '../../shared/model-provider'
import { isPersonal } from '../../shared/personal'
import { providerDefinition, providerLabel } from '../../shared/provider-runtime'
import type { AgentTemplate } from '../../shared/agent-library'
import { defaultToolSettings } from '../../shared/tool-settings'
import type { Operation, OperationRegistry } from '../agents/operations'
import { InterruptedRun } from '../agents/runtime/errors'
import {
  WorkspaceCapabilityCatalog,
  type CapabilityCatalogHost,
  type CapabilityResource,
} from './workspace-capability-catalog'
import { withLibraryPlugins } from './workspace-plugins'
import type { WorkspaceTeamSettings } from './workspace-team-settings'

export interface AgentSetupApprovalItem {
  member: TeamMember
  plugins: Plugin[]
  provider?: {
    provider: ModelProvider
    name: string
    model: string | null
    reasoningEffort: ReasoningEffort | null
    contextTier?: TeamMember['contextTier']
  }
}

export interface AgentSetupApprovalRequest {
  items: AgentSetupApprovalItem[]
  totalAgents: number
}

export type AgentSetupAuthorization = (request: AgentSetupApprovalRequest) => Promise<void>

export interface AgentRemovalApprovalItem {
  member: TeamMember
  provider: ModelProvider
  providerName: string
  model: string | null
}

export type AgentRemovalAuthorization = (items: AgentRemovalApprovalItem[]) => Promise<void>

interface AgentSetupPlan {
  requested: TeamMember
  pluginIds: string[] | undefined
  previousMember?: TeamMember
}

interface AgentSetupAccess {
  check(): void
  authority?: TeamMember
  authorize?: AgentSetupAuthorization
}

export class WorkspaceAgentSetup {
  private readonly catalog: WorkspaceCapabilityCatalog

  constructor(
    private readonly settings: WorkspaceTeamSettings,
    private readonly operations: OperationRegistry,
    private readonly host: CapabilityCatalogHost,
  ) {
    this.catalog = new WorkspaceCapabilityCatalog(settings, operations, host)
  }

  private requireCoordinator(project: Project, operation: Operation, signal: AbortSignal): void {
    if (signal.aborted || operation.controller.signal.aborted || !this.operations.has(operation.id))
      throw new InterruptedRun()
    if (isPersonal(project)) throw new Error('Multi-Agent Teams are not available in Instant chat.')
    this.settings.requireSettings(project)
    const coordinator = this.settings.coordinator(project)
    if (
      operation.projectId !== project.id ||
      operation.memberId !== coordinator.id ||
      this.operations.lease(project.id, coordinator.id)?.operationId !== operation.id
    )
      throw new Error('Only the active Coordinator can configure project Agents.')
  }

  listCapabilities(
    project: Project,
    operation: Operation,
    query: AgentCapabilityQuery,
    signal: AbortSignal,
  ): Promise<AgentCapabilityCatalogue> {
    return this.catalog.capabilities(project, query, () =>
      this.requireCoordinator(project, operation, signal),
    )
  }

  private buildCreatedMember(
    project: Project,
    coordinator: TeamMember,
    input: CreateAgentInput,
  ): TeamMember {
    const coordinatorProvider = effectiveProvider(project.team, coordinator)
    const provider = structuredClone(input.provider ?? coordinatorProvider)
    const sameAsCoordinator = sameProvider(provider, coordinatorProvider)
    const coordinatorModel = effectiveModel(project.team, coordinator)
    const tools = effectiveAgentTools(project.team, coordinator)
    return {
      id: randomUUID(),
      name: input.name,
      prompt: input.prompt,
      settingsMode: 'explicit',
      provider,
      model: input.model !== undefined ? input.model : sameAsCoordinator ? coordinatorModel : null,
      contextTier: input.contextTier,
      reasoningEffort:
        input.reasoningEffort !== undefined
          ? input.reasoningEffort
          : sameAsCoordinator && (input.model === undefined || input.model === coordinatorModel)
            ? coordinator.reasoningEffort
            : null,
      plugins: [],
      tools: {
        builtins: [...tools.settings.builtins],
        disabled: [...tools.disabled],
        ...input.tools,
      },
    }
  }

  async addAgents(
    project: Project,
    operation: Operation,
    inputs: (AddLibraryAgentInput | CreateAgentInput)[],
    authorize: AgentSetupAuthorization,
    signal: AbortSignal,
  ): Promise<AgentConfigurationResult[]> {
    this.requireCoordinator(project, operation, signal)
    const coordinator = this.settings.coordinator(project)
    const library = new Map(this.host.library().map(({ plugin }) => [plugin.id, plugin]))
    const existing = new Map(this.host.templates().map((template) => [template.id, template]))
    const selected = new Set<AgentTemplate>()
    const plans = inputs.map((input) => {
      if (!('templateId' in input))
        return {
          requested: this.buildCreatedMember(project, coordinator, input),
          pluginIds: input.plugins ?? [],
        }
      const template = existing.get(input.templateId)
      if (!template || template.revision !== input.revision)
        throw new Error(
          'Agent template changed or was deleted. Search list_agent_capabilities again.',
        )
      selected.add(template)
      const pluginIds = template.plugins.map((ref) => {
        if (library.get(ref.id)?.type !== ref.type)
          throw new Error(
            `${template.name}: ${ref.name} is missing from the global library. Repair the template before adding it.`,
          )
        return ref.id
      })
      return {
        requested: this.buildCreatedMember(project, coordinator, {
          ...input,
          name: template.name,
          prompt: template.prompt,
        }),
        pluginIds,
      }
    })
    const check = () => {
      this.requireCoordinator(project, operation, signal)
      if (!selected.size) return
      const templates = this.host.templates()
      for (const template of selected)
        if (
          !templates.some((item) => item.id === template.id && item.revision === template.revision)
        )
          throw new Error(
            'Agent template changed or was deleted. Search list_agent_capabilities again.',
          )
      const plugins = new Map(this.host.library().map(({ plugin }) => [plugin.id, plugin]))
      for (const plan of plans)
        for (const id of plan.pluginIds)
          if (!isDeepStrictEqual(library.get(id), plugins.get(id)))
            throw new Error('A library capability changed. Read the catalogue again and retry.')
    }
    return this.saveAgents(project, plans, {
      check,
      authority: coordinator,
      authorize,
    })
  }

  async createAgentForUser(
    project: Project,
    input: CreateUserAgentInput,
  ): Promise<AgentConfigurationResult> {
    if (isPersonal(project)) throw new Error('Multi-Agent Teams are not available in Instant chat.')
    if (project.team.members.some((member) => member.id === input.id))
      throw new Error('This Agent already exists. Reload the saved Team before creating another.')
    const [result] = await this.saveAgents(
      project,
      [
        {
          requested: {
            ...input,
            plugins: [],
            tools: {
              builtins: [
                ...(input.tools?.builtins ??
                  (project.team.tools ?? defaultToolSettings()).builtins),
              ],
              disabled: [...(input.tools?.disabled ?? [])],
            },
          },
          pluginIds: input.plugins ?? [],
        },
      ],
      { check: () => this.settings.requireSettings(project) },
    )
    return result!
  }

  async updateAgent(
    project: Project,
    operation: Operation,
    memberId: string,
    input: UpdateAgentInput,
    authorize: AgentSetupAuthorization,
    signal: AbortSignal,
  ): Promise<AgentConfigurationResult> {
    this.requireCoordinator(project, operation, signal)
    const member = this.settings.member(project, memberId)
    if (member.id === project.team.coordinatorId)
      throw new Error('The Coordinator cannot replace its own configuration.')
    const previousProvider = effectiveProvider(project.team, member)
    const nextProvider = structuredClone(input.provider ?? previousProvider)
    const providerChanged = !sameProvider(previousProvider, nextProvider)
    const tools = effectiveAgentTools(project.team, member)
    const [result] = await this.saveAgents(
      project,
      [
        {
          requested: {
            ...member,
            settingsMode: 'explicit',
            provider: nextProvider,
            contextTier:
              input.contextTier !== undefined
                ? input.contextTier
                : providerChanged ||
                    (input.model !== undefined &&
                      input.model !== effectiveModel(project.team, member))
                  ? undefined
                  : member.contextTier,
            model:
              input.model !== undefined
                ? input.model
                : providerChanged
                  ? null
                  : effectiveModel(project.team, member),
            reasoningEffort:
              input.reasoningEffort !== undefined
                ? input.reasoningEffort
                : providerChanged
                  ? null
                  : member.reasoningEffort,
            plugins: [...effectivePluginIds(project.team, member)],
            excludedPlugins: [],
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            tools: {
              builtins: [...(member.tools?.builtins ?? tools.settings.builtins)],
              disabled: [...tools.disabled],
              ...input.tools,
            },
          },
          pluginIds: input.plugins,
          previousMember: member,
        },
      ],
      {
        check: () => this.requireCoordinator(project, operation, signal),
        authority: this.settings.coordinator(project),
        authorize,
      },
    )
    return result!
  }

  async removeAgents(
    project: Project,
    operation: Operation,
    memberIds: string[],
    authorize: AgentRemovalAuthorization,
    signal: AbortSignal,
  ): Promise<AgentRemovalResult> {
    this.requireCoordinator(project, operation, signal)
    if (!memberIds.length) throw new Error('Provide at least one Agent ID to remove.')
    if (new Set(memberIds).size !== memberIds.length)
      throw new Error('Agent IDs to remove must be unique.')
    const previousTeam = project.team
    const targets = memberIds.map((id) => this.settings.member(project, id))
    for (const target of targets) {
      if (target.id === project.team.coordinatorId)
        throw new Error('The Coordinator cannot be removed.')
    }
    const checkCurrent = () => {
      this.requireCoordinator(project, operation, signal)
      if (project.team !== previousTeam)
        throw new Error('The Team changed while removing Agents. Read it again and retry.')
      for (const target of targets) {
        if (this.operations.hasAgent(project.id, target.id))
          throw new Error(`Agent "${target.name}" is busy. Wait or stop it before removing it.`)
      }
    }
    checkCurrent()
    const profiles = this.host.providers()
    const items: AgentRemovalApprovalItem[] = targets.map((member) => {
      const provider = structuredClone(effectiveProvider(previousTeam, member))
      return {
        member: structuredClone(member),
        provider,
        providerName: providerLabel(provider, profiles),
        model: effectiveModel(previousTeam, member),
      }
    })
    const removedIds = new Set(targets.map((member) => member.id))
    const team = teamSchema.parse({
      ...previousTeam,
      members: previousTeam.members.filter((member) => !removedIds.has(member.id)),
    })
    await authorize(items)
    checkCurrent()
    await this.settings.commitTeam(project, team, previousTeam)
    return {
      removed: items.map(({ member, provider, providerName, model }) => ({
        id: member.id,
        name: member.name,
        provider,
        providerName,
        model,
      })),
      remainingCount: project.team.members.length,
    }
  }

  private async saveAgents(
    project: Project,
    plans: AgentSetupPlan[],
    access: AgentSetupAccess,
  ): Promise<AgentConfigurationResult[]> {
    const previousTeam = project.team
    const checkCurrent = () => {
      access.check()
      if (project.team !== previousTeam)
        throw new Error('The Team changed while configuring this Agent. Read it again and retry.')
      for (const { requested } of plans)
        if (this.operations.hasAgent(project.id, requested.id))
          throw new Error(
            `Agent "${requested.name}" is busy. Wait or stop it before configuring it.`,
          )
    }
    checkCurrent()
    const profiles = this.host.providers()
    const resources = this.catalog.resources(project)
    const coordinatorProvider = access.authority
      ? effectiveProvider(previousTeam, access.authority)
      : undefined
    const allowed = access.authority && effectiveAgentTools(previousTeam, access.authority)

    const prepared = [] as {
      plan: AgentSetupPlan
      member: TeamMember
      targetProvider: ModelProvider
      providerName: string
      needsProviderApproval: boolean
      validateProviderSelection: () => string | null
      selected: CapabilityResource[]
      capabilities: AgentCapability[]
    }[]

    for (const plan of plans) {
      checkCurrent()
      const { requested, pluginIds, previousMember } = plan
      const targetProvider = effectiveProvider(previousTeam, requested)
      const resolvedDefinition = providerDefinition(targetProvider, profiles)
      const providerName = providerLabel(targetProvider, profiles)
      const previousProvider = previousMember
        ? effectiveProvider(previousTeam, previousMember)
        : undefined
      const needsProviderApproval = Boolean(
        coordinatorProvider &&
        !sameProvider(targetProvider, coordinatorProvider) &&
        !(previousProvider && sameProvider(targetProvider, previousProvider)),
      )
      const validateProviderSelection = (): string | null => {
        if (!access.authority) return requested.model
        const currentProfiles = this.host.providers()
        const currentConnections = this.host.connections()
        const currentDefinition = providerDefinition(targetProvider, currentProfiles)
        if (!sameProvider(currentDefinition, resolvedDefinition))
          throw new Error(
            `Provider "${providerName}" changed while configuring this Agent. Read capabilities again and retry.`,
          )
        const connection = providerModelConnection(
          targetProvider,
          currentProfiles,
          currentConnections,
        )
        if (needsProviderApproval) {
          if (!connection || !isModelConnected(connection))
            throw new Error(
              `Provider "${providerName}" is not connected. Sign in or refresh its model catalogue in Global > Providers before assigning it.`,
            )
          if (currentDefinition.type !== MODEL_PROVIDER.copilot && connection.models.length === 0)
            throw new Error(
              `No model catalogue is loaded for "${providerName}". Refresh its models in Global > Providers before assigning it.`,
            )
        }
        if (currentDefinition.type !== MODEL_PROVIDER.copilot && !requested.model?.trim())
          throw new Error(
            `${requested.name}: choose an explicit model from "${providerName}"'s catalogue.`,
          )
        const models = connection?.models ?? []
        if (
          requested.contextTier &&
          (!isNativeAccountProvider(targetProvider) ||
            !catalogModel(models, requested.model)?.contextWindows)
        )
          throw new Error(
            `${requested.name}: long context is unavailable. Check list_agent_capabilities or use the model default.`,
          )
        if (requested.model && models.length > 0) {
          const matched = catalogModel(models, requested.model)
          if (!matched)
            throw new Error(
              `${requested.name}: model "${requested.model}" is not in "${providerName}"'s available model catalogue. Call list_agent_capabilities to inspect available models.`,
            )
          if (
            requested.reasoningEffort != null &&
            isNativeAccountProvider(currentDefinition) &&
            (matched.supportsReasoningEffort === false ||
              (matched.supportedReasoningEfforts &&
                !matched.supportedReasoningEfforts.includes(requested.reasoningEffort)))
          )
            throw new Error(
              `${requested.name}: model "${matched.id}" does not support reasoning effort "${requested.reasoningEffort}".`,
            )
          if (
            previousMember &&
            requested.contextTier === undefined &&
            requested.model === effectiveModel(previousTeam, previousMember) &&
            matched.contextWindows?.longAliases?.includes(requested.model)
          )
            return requested.model
          return matched.id
        }
        return requested.model
      }
      const validatedModel = validateProviderSelection()
      const selected = (pluginIds ?? [...effectivePluginIds(previousTeam, requested)]).map((id) => {
        const resource = resources.find((entry) => entry.plugin.id === id)
        if (!resource)
          throw new Error(`Unknown Plugin: ${id}. Read the capability catalogue again.`)
        return resource
      })
      const capabilities: AgentCapability[] = []
      for (const resource of selected) {
        checkCurrent()
        const capability = await this.catalog.describePlugin(
          project,
          resource,
          previousMember ?? requested,
        )
        if (pluginIds && !capability.assignable)
          throw new Error(`${capability.name}: ${capability.unavailableReason}`)
        capabilities.push(capability)
      }
      const configured = { ...requested, model: validatedModel }
      const member =
        pluginIds === undefined
          ? configured
          : {
              ...configured,
              plugins: [...pluginIds],
              excludedPlugins: [],
            }
      prepared.push({
        plan,
        member,
        targetProvider,
        providerName,
        needsProviderApproval,
        validateProviderSelection,
        selected,
        capabilities,
      })
    }

    const pluginsToAdd = prepared.flatMap((entry) =>
      entry.plan.pluginIds
        ? entry.selected.map((resource) => resource.library?.plugin ?? resource.plugin)
        : [],
    )
    let team = withLibraryPlugins(previousTeam, pluginsToAdd)
    for (const entry of prepared) {
      const previous =
        entry.plan.previousMember && effectiveAgentTools(previousTeam, entry.plan.previousMember)
      const current = effectiveAgentTools(team, entry.member)
      if (
        allowed &&
        ((entry.member.tools?.builtins ?? current.settings.builtins).some(
          (id) =>
            !allowed.settings.builtins.includes(id) &&
            !(entry.plan.previousMember?.tools?.builtins ?? previous?.settings.builtins)?.includes(
              id,
            ),
        ) ||
          allowed.disabled.some(
            (id) => !current.disabled.includes(id) && (!previous || previous.disabled.includes(id)),
          ))
      )
        throw new Error('Agent configuration cannot broaden the Coordinator’s tool capabilities.')
    }
    let nextMembers = [...team.members]
    for (const entry of prepared) {
      if (entry.plan.previousMember)
        nextMembers = nextMembers.map((member) =>
          member.id === entry.member.id ? entry.member : member,
        )
      else nextMembers.push(entry.member)
    }
    team = teamSchema.parse({ ...team, members: nextMembers })
    const savedMembers = prepared.map((entry) => {
      const saved = team.members.find((member) => member.id === entry.member.id)!
      this.settings.validateMember(project, team, saved, true)
      return saved
    })
    const approvalItems: AgentSetupApprovalItem[] = []
    for (const [index, entry] of prepared.entries()) {
      const savedMember = savedMembers[index]!
      const approvalPlugins = entry.selected
        .filter(
          (_resource, capabilityIndex) => entry.capabilities[capabilityIndex]!.requiresApproval,
        )
        .map((resource) => resource.plugin)
      const providerApproval = entry.needsProviderApproval
        ? {
            provider: entry.targetProvider,
            name: entry.providerName,
            model: savedMember.model,
            reasoningEffort: savedMember.reasoningEffort ?? null,
            contextTier: savedMember.contextTier,
          }
        : undefined
      if (approvalPlugins.length || providerApproval)
        approvalItems.push({
          member: savedMember,
          plugins: approvalPlugins,
          ...(providerApproval ? { provider: providerApproval } : {}),
        })
    }
    if (approvalItems.length && access.authorize)
      await access.authorize({ items: approvalItems, totalAgents: prepared.length })
    checkCurrent()
    for (const entry of prepared) entry.validateProviderSelection()
    const toolsChanged = prepared.some((entry) => {
      const previous =
        entry.plan.previousMember && effectiveAgentTools(previousTeam, entry.plan.previousMember)
      const current = effectiveAgentTools(team, entry.member)
      return entry.plan.previousMember
        ? !isDeepStrictEqual(current, previous) ||
            !isDeepStrictEqual(
              [...effectivePluginIds(previousTeam, entry.plan.previousMember)].sort(),
              [...effectivePluginIds(team, entry.member)].sort(),
            )
        : entry.selected.length > 0
    })
    if (toolsChanged) await this.settings.resetToolModes(project.id)
    checkCurrent()
    for (const entry of prepared) entry.validateProviderSelection()
    await this.settings.commitTeam(project, team, previousTeam)
    return prepared.map((entry, index) => ({
      member: structuredClone(savedMembers[index]!),
      providerName: entry.providerName,
      capabilities: entry.capabilities.map((capability) => ({
        ...capability,
        assigned: true,
        requiresApproval: false,
      })),
    }))
  }
}
