import { isDeepStrictEqual } from 'node:util'
import type { AgentTemplate } from '../../shared/agent-library'
import type {
  AgentAvailableModel,
  AgentAvailableProvider,
  AgentCapability,
  AgentCapabilityCatalogue,
  AgentCapabilityQuery,
} from '../../shared/agent-setup'
import { effectiveModel, effectivePluginIds, effectiveProvider } from '../../shared/agent-settings'
import type { Plugin, Project, TeamMember } from '../../shared/contracts'
import {
  isModelConnected,
  providerModelConnection,
  type ModelConnection,
} from '../../shared/model-connections'
import {
  MODEL_PROVIDER,
  NATIVE_MODEL_PROVIDER,
  sameProvider,
  type ModelProvider,
  type ProviderProfile,
} from '../../shared/model-provider'
import {
  pluginEnvironmentNames,
  type PluginCheck,
  type PluginLibraryEntry,
} from '../../shared/plugin-library'
import { providerDefinition, providerLabel } from '../../shared/provider-runtime'
import type { OperationRegistry } from '../agents/operations'
import { inspectSkill } from '../plugins/skill-importer'
import { redactToolText } from '../tools/redaction'
import type { WorkspaceTeamSettings } from './workspace-team-settings'

export const PROVIDER_MODEL_LIST_LIMIT = 50

export interface CapabilityCatalogHost {
  library(): PluginLibraryEntry[]
  templates(): AgentTemplate[]
  checks(): PluginCheck[]
  credentialNames(): Record<string, string[]>
  providers(): ProviderProfile[]
  connections(): ModelConnection[]
}

export interface CapabilityResource {
  plugin: Plugin
  library?: PluginLibraryEntry
}

export class WorkspaceCapabilityCatalog {
  constructor(
    private readonly settings: WorkspaceTeamSettings,
    private readonly operations: OperationRegistry,
    private readonly host: CapabilityCatalogHost,
  ) {}

  resources(project: Project): CapabilityResource[] {
    const library = this.host.library()
    return [
      ...project.team.plugins.map((plugin) => ({
        plugin,
        library: library.find((entry) => entry.plugin.id === plugin.id),
      })),
      ...library
        .filter((entry) => !project.team.plugins.some((plugin) => plugin.id === entry.plugin.id))
        .map((entry) => ({ plugin: entry.plugin, library: entry })),
    ]
  }

  async describePlugin(
    project: Project,
    resource: CapabilityResource,
    member?: TeamMember,
  ): Promise<AgentCapability> {
    const { plugin, library } = resource
    const coordinator = this.settings.coordinator(project)
    const assigned = member ? effectivePluginIds(project.team, member).has(plugin.id) : false
    const result: AgentCapability = {
      id: plugin.id,
      name: plugin.name,
      type: plugin.type,
      source: project.team.plugins.some((entry) => entry.id === plugin.id) ? 'team' : 'library',
      description: null,
      status: 'unchecked',
      tools: [],
      assigned,
      assignable: true,
      requiresApproval: !assigned && !effectivePluginIds(project.team, coordinator).has(plugin.id),
      unavailableReason: null,
    }
    if (!plugin.enabled || (library && !library.plugin.enabled))
      result.unavailableReason =
        'This Plugin is disabled. Review it in Skills & MCP or Manage Team.'
    else if (library && !isDeepStrictEqual(plugin, { ...library.plugin, enabled: true }))
      result.unavailableReason =
        'The Team and library have different definitions. Review this Plugin in Manage Team.'
    result.assignable = result.unavailableReason === null
    if (!result.assignable) return result
    if (plugin.type === 'skill') {
      try {
        const metadata = await inspectSkill(plugin.directory)
        result.description = redactToolText(metadata.description).slice(0, 2_000)
        result.status = 'ready'
      } catch {
        result.status = 'configuration-required'
        result.assignable = false
        result.unavailableReason =
          'Skill files could not be validated. Review this Skill in Skills & MCP settings.'
      }
    } else {
      const check = this.host.checks().find((entry) => entry.id === plugin.id)
      const missing = pluginEnvironmentNames(plugin).some(
        (name) =>
          !this.host.credentialNames()[plugin.id]?.includes(name) &&
          !process.env[plugin.environmentAliases?.[name] ?? name],
      )
      result.status = missing ? 'configuration-required' : (check?.status ?? 'unchecked')
      result.tools = (check?.tools ?? []).slice(0, 5).map((tool) => ({
        id: redactToolText(tool.id).slice(0, 320),
        name: redactToolText(tool.name).slice(0, 160),
        description: redactToolText(tool.description).slice(0, 400),
      }))
      result.description = result.tools.map((tool) => tool.description).join('\n') || null
    }
    return result
  }

  availableModels(
    provider: ModelProvider,
    models: ModelConnection['models'],
    query?: string,
  ): AgentAvailableModel[] {
    const text = query?.toLowerCase()
    let selected = models
    if (models.length > PROVIDER_MODEL_LIST_LIMIT) {
      const picked: ModelConnection['models'] = []
      const seen = new Set<string>()
      const add = (items: ModelConnection['models']) => {
        for (const item of items) {
          if (picked.length >= PROVIDER_MODEL_LIST_LIMIT) break
          if (seen.has(item.id)) continue
          seen.add(item.id)
          picked.push(item)
        }
      }
      if (text) add(models.filter((item) => `${item.id} ${item.name}`.toLowerCase().includes(text)))
      add(models.filter((item) => item.isDefault))
      add(models)
      selected = picked
    }
    return selected.map((model) => ({
      id: model.id,
      name: redactToolText(model.name).slice(0, 200),
      ...(model.isDefault ? { isDefault: true } : {}),
      ...(provider.type !== MODEL_PROVIDER.profile && model.contextWindows
        ? {
            contextWindows: {
              defaultTokens: model.contextWindows.defaultTokens,
              longTokens: model.contextWindows.longTokens,
            },
          }
        : {}),
      ...(model.supportsReasoningEffort !== undefined
        ? { supportsReasoningEffort: model.supportsReasoningEffort }
        : {}),
      ...(model.supportedReasoningEfforts?.length
        ? { supportedReasoningEfforts: [...model.supportedReasoningEfforts] }
        : {}),
      ...(model.defaultReasoningEffort
        ? { defaultReasoningEffort: model.defaultReasoningEffort }
        : {}),
    }))
  }

  availableProviders(
    project: Project,
    query?: string,
    member?: TeamMember,
  ): AgentAvailableProvider[] {
    const coordinator = this.settings.coordinator(project)
    const coordinatorProvider = effectiveProvider(project.team, coordinator)
    const memberProvider = member ? effectiveProvider(project.team, member) : undefined
    const profiles = this.host.providers()
    const connections = this.host.connections()
    const references: ModelProvider[] = [
      ...Object.values(NATIVE_MODEL_PROVIDER).map((type) => ({ type })),
      ...profiles.map((profile) => ({ type: MODEL_PROVIDER.profile, id: profile.id })),
    ]
    return references.map((reference) => {
      const definition = providerDefinition(reference, profiles)
      const connection = providerModelConnection(reference, profiles, connections)
      const connected = Boolean(connection && isModelConnected(connection))
      const matchesCoordinator = sameProvider(reference, coordinatorProvider)
      const matchesMember = Boolean(memberProvider && sameProvider(reference, memberProvider))
      const allModels = connection?.models ?? []
      let unavailableReason: string | null = null
      if (!connected && !matchesCoordinator && !matchesMember)
        unavailableReason =
          reference.type === MODEL_PROVIDER.profile
            ? 'This Provider connection has not been verified yet. Refresh its model catalogue in Global > Providers first.'
            : 'This Provider is not connected. Sign in or check accounts in Global > Providers first.'
      else if (
        connected &&
        !matchesCoordinator &&
        !matchesMember &&
        definition.type !== MODEL_PROVIDER.copilot &&
        allModels.length === 0
      )
        unavailableReason =
          'No models are loaded for this Provider yet. Refresh its model catalogue in Global > Providers first.'
      return {
        provider: reference,
        name: redactToolText(providerLabel(reference, profiles)).slice(0, 200),
        status: connection?.status ?? 'disconnected',
        authenticated: Boolean(connection?.authenticated),
        usable: unavailableReason === null,
        requiresApproval: !matchesCoordinator && !matchesMember,
        models: this.availableModels(reference, allModels, query),
        totalModels: allModels.length,
        ...(connection?.modelsError
          ? { modelsError: redactToolText(connection.modelsError).slice(0, 400) }
          : {}),
        unavailableReason,
      }
    })
  }

  async capabilities(
    project: Project,
    query: AgentCapabilityQuery,
    checkCurrent: () => void,
  ): Promise<AgentCapabilityCatalogue> {
    checkCurrent()
    const team = project.team
    const member = query.memberId ? this.settings.member(project, query.memberId) : undefined
    const text = query.query?.toLowerCase()
    const resolved = new Map<CapabilityResource, AgentCapability>()
    const inspectResource = async (resource: CapabilityResource): Promise<AgentCapability> => {
      const cached = resolved.get(resource)
      if (cached) return cached
      checkCurrent()
      const capability = await this.describePlugin(project, resource, member)
      resolved.set(resource, capability)
      return capability
    }
    const allResources = this.resources(project)
    const resources: CapabilityResource[] = []
    for (const resource of allResources) {
      if (!text) {
        resources.push(resource)
        continue
      }
      if (`${resource.plugin.name} ${resource.plugin.type}`.toLowerCase().includes(text)) {
        resources.push(resource)
        continue
      }
      if (resource.plugin.type === 'mcp') {
        const check = this.host.checks().find((entry) => entry.id === resource.plugin.id)
        if (
          check?.tools.some((tool) =>
            `${tool.name} ${tool.description}`.toLowerCase().includes(text),
          )
        )
          resources.push(resource)
      } else {
        const capability = await inspectResource(resource)
        if (capability.description?.toLowerCase().includes(text)) resources.push(resource)
      }
    }
    const capabilities: AgentCapability[] = []
    for (const resource of resources.slice(query.offset, query.offset + query.limit)) {
      capabilities.push(await inspectResource(resource))
    }
    checkCurrent()
    if (project.team !== team)
      throw new Error('The Team changed while reading capabilities. Read it again and retry.')
    const templates = this.host
      .templates()
      .filter(
        ({ name, description }) => !text || `${name} ${description}`.toLowerCase().includes(text),
      )
    const end = query.offset + query.limit
    return {
      agentTemplates: templates
        .slice(query.offset, end)
        .map(({ id, revision, name, description }) => ({
          id,
          revision,
          name: redactToolText(name),
          description: redactToolText(description),
        })),
      nextTemplateOffset: end < templates.length ? end : null,
      coordinatorId: project.team.coordinatorId,
      members: project.team.members.map((entry) => ({
        id: entry.id,
        name: entry.name,
        provider: structuredClone(effectiveProvider(project.team, entry)),
        model: effectiveModel(project.team, entry),
        reasoningEffort: entry.reasoningEffort ?? null,
        contextTier: entry.contextTier ?? null,
        plugins: [...effectivePluginIds(project.team, entry)],
        busy: this.operations.hasAgent(project.id, entry.id),
      })),
      ...(member ? { member: structuredClone(member) } : {}),
      providers: this.availableProviders(project, query.query, member),
      capabilities,
      total: resources.length,
      nextOffset: query.offset + query.limit < resources.length ? query.offset + query.limit : null,
    }
  }
}
