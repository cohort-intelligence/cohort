import { z } from 'zod'
import { savedAgentTemplateSchema, type AgentTemplate } from './agent-library'
import {
  teamSchema,
  reasoningEffortSchema,
  type ModelReasoningEffort,
  type ReasoningEffort,
  type TeamMember,
} from './team-model'
import type { ModelConnection } from './model-connections'
import { pluginCheckSchema, type PluginCheck } from './plugin-library'
import { PLUGIN_TYPE, TEAM_LIMITS } from './team-values'
import { agentToolSelectionSchema } from './tool-settings'
import { modelProviderSchema, type ModelProvider } from './model-provider'

const memberFields = teamSchema.shape.members.element.shape
const configurationSchema = z
  .object({
    name: memberFields.name,
    prompt: memberFields.prompt,
    provider: modelProviderSchema,
    model: memberFields.model.removeDefault(),
    reasoningEffort: reasoningEffortSchema.nullable(),
    contextTier: memberFields.contextTier.describe(
      'Normally omit. Use long only when the model advertises contextWindows and the task needs extra context. Use null to reset to the model default.',
    ),
    plugins: z
      .array(z.string().min(1).max(160))
      .refine((ids) => new Set(ids).size === ids.length, 'Plugin IDs must be unique.'),
    tools: agentToolSelectionSchema,
  })
  .strict()

export const createAgentSchema = configurationSchema.partial({
  provider: true,
  model: true,
  reasoningEffort: true,
  plugins: true,
  tools: true,
})
export type CreateAgentInput = z.infer<typeof createAgentSchema>

export const addLibraryAgentSchema = createAgentSchema
  .omit({ name: true, prompt: true, plugins: true })
  .extend({
    templateId: savedAgentTemplateSchema.shape.id,
    revision: savedAgentTemplateSchema.shape.revision,
  })
export type AddLibraryAgentInput = z.infer<typeof addLibraryAgentSchema>

export const createUserAgentSchema = createAgentSchema.extend({
  id: z.uuid(),
  settingsMode: z.literal('explicit'),
  provider: modelProviderSchema,
  model: memberFields.model.removeDefault(),
  excludedPlugins: memberFields.excludedPlugins,
})
export type CreateUserAgentInput = z.infer<typeof createUserAgentSchema>

export const updateAgentSchema = configurationSchema
  .partial()
  .refine(
    (changes) => Object.values(changes).some((value) => value !== undefined),
    'Provide at least one Agent setting to change.',
  )
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>

export const agentCapabilityQuerySchema = z
  .object({
    memberId: z.string().min(1).max(160).optional(),
    query: z.string().trim().max(160).optional(),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(20).default(10),
  })
  .strict()
export type AgentCapabilityQuery = z.infer<typeof agentCapabilityQuerySchema>

export interface AgentCapability {
  id: string
  name: string
  type: 'skill' | 'mcp'
  source: 'team' | 'library'
  description: string | null
  status: PluginCheck['status']
  tools: PluginCheck['tools']
  assigned: boolean
  assignable: boolean
  requiresApproval: boolean
  unavailableReason: string | null
}

export interface AgentAvailableModel {
  id: string
  name: string
  isDefault?: boolean
  supportsReasoningEffort?: boolean
  supportedReasoningEfforts?: ModelReasoningEffort[]
  defaultReasoningEffort?: ModelReasoningEffort
  contextWindows?: ModelConnection['models'][number]['contextWindows']
}

export interface AgentAvailableProvider {
  provider: ModelProvider
  name: string
  status: ModelConnection['status']
  authenticated: boolean
  usable: boolean
  requiresApproval: boolean
  models: AgentAvailableModel[]
  totalModels: number
  modelsError?: string | null
  unavailableReason: string | null
}

export interface AgentConfigurationResult {
  member: TeamMember
  providerName: string
  capabilities: AgentCapability[]
}

export interface AgentRemovalResult {
  removed: (Pick<TeamMember, 'id' | 'name'> & {
    provider: ModelProvider
    providerName: string
    model: string | null
  })[]
  remainingCount: number
}

export const AGENT_CREATION_PREVIEW_LIMIT = 600
export const agentCreationSchema = z.object({
  memberId: memberFields.id,
  name: memberFields.name,
  instructionsPreview: z.string().max(AGENT_CREATION_PREVIEW_LIMIT),
  runtime: z
    .object({
      providerName: z.string().min(1).max(200),
      model: z.string().min(1).max(512).nullable(),
      reasoningEffort: reasoningEffortSchema.nullable().optional(),
      contextTier: memberFields.contextTier,
    })
    .optional(),
  capabilities: z.array(
    z.object({
      id: z.string().min(1).max(160),
      name: z.string().min(1).max(TEAM_LIMITS.pluginName),
      type: z.enum(PLUGIN_TYPE),
      status: pluginCheckSchema.shape.status,
    }),
  ),
})
export type AgentCreation = z.infer<typeof agentCreationSchema>

export const agentUpdateSchema = agentCreationSchema.extend({
  changedFields: z.array(z.string().min(1).max(40)).max(10),
})
export type AgentUpdate = z.infer<typeof agentUpdateSchema>

export interface AgentCapabilityCatalogue {
  coordinatorId: string
  agentTemplates: Pick<AgentTemplate, 'id' | 'revision' | 'name' | 'description'>[]
  nextTemplateOffset: number | null
  members: (Pick<TeamMember, 'id' | 'name' | 'model' | 'plugins' | 'contextTier'> & {
    provider: ModelProvider
    reasoningEffort: ReasoningEffort | null
    busy: boolean
  })[]
  member?: TeamMember
  providers: AgentAvailableProvider[]
  capabilities: AgentCapability[]
  total: number
  nextOffset: number | null
}
