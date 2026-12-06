import { z } from 'zod'
import { MODEL_REASONING_EFFORT, SESSION_REASONING_EFFORT } from './runtime-values'
import { MCP_TRANSPORT, MEMBER_ROLE, PLUGIN_TYPE, TEAM_LIMITS } from './team-values'
import { agentToolSelectionSchema, toolSettingsSchema } from './tool-settings'
import { modelProviderSchema } from './model-provider'

const id = z.string().min(1).max(160)
const text = z.string().trim().min(1)
export const MAX_TEAM_MEMBERS = TEAM_LIMITS.members
export const reasoningEffortSchema = z.enum(SESSION_REASONING_EFFORT)
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>
export const modelReasoningEffortSchema = z.enum(MODEL_REASONING_EFFORT)
export type ModelReasoningEffort = z.infer<typeof modelReasoningEffortSchema>
export const memberRoleSchema = z.enum(MEMBER_ROLE)
export type MemberRole = z.infer<typeof memberRoleSchema>

const pluginBase = { id, name: text.max(TEAM_LIMITS.pluginName), enabled: z.boolean() }
export const pluginSchema = z.discriminatedUnion('type', [
  z.object({ ...pluginBase, type: z.literal(PLUGIN_TYPE.skill), directory: text }).strict(),
  z
    .object({
      ...pluginBase,
      type: z.literal(PLUGIN_TYPE.mcp),
      transport: z.enum(MCP_TRANSPORT),
      command: z.string().default(''),
      args: z.array(z.string()).default([]),
      cwd: z.string().trim().min(1).max(4096).optional(),
      url: z.string().default(''),
      environment: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
      environmentAliases: z
        .record(
          z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
          z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        )
        .optional(),
      headerEnvironment: z
        .record(
          z
            .string()
            .min(1)
            .max(256)
            .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
          z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        )
        .optional(),
      headerPrefixes: z.record(z.string(), z.enum(['Bearer ', 'Basic '])).optional(),
    })
    .strict()
    .superRefine((plugin, context) => {
      for (const name of Object.keys(plugin.environmentAliases ?? {}))
        if (plugin.transport !== 'stdio' || !plugin.environment.includes(name))
          context.addIssue({
            code: 'custom',
            message: 'Environment aliases must match local variables.',
          })
      for (const header of Object.keys(plugin.headerPrefixes ?? {}))
        if (plugin.transport !== 'http' || !plugin.headerEnvironment?.[header])
          context.addIssue({
            code: 'custom',
            message: 'Header prefixes must match HTTP header variables.',
          })
      if (plugin.transport === 'http' && plugin.cwd)
        context.addIssue({
          code: 'custom',
          message: 'Working directories apply only to local services.',
        })
    }),
])
export type Plugin = z.infer<typeof pluginSchema>

export const teamSchema = z
  .object({
    version: z.literal(1),
    defaults: z.object({
      model: text.nullable().default(null),
      plugins: z.array(id).default([]),
      provider: modelProviderSchema.nullable().optional(),
    }),
    members: z
      .array(
        z
          .object({
            id,
            name: text.max(TEAM_LIMITS.memberName),
            role: memberRoleSchema,
            prompt: text.max(TEAM_LIMITS.prompt),
            settingsMode: z.literal('explicit').optional(),
            provider: modelProviderSchema.nullable().optional(),
            model: text.nullable().default(null),
            reasoningEffort: reasoningEffortSchema.nullable().optional(),
            plugins: z.array(id).default([]),
            excludedPlugins: z.array(id).optional(),
            tools: agentToolSelectionSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_TEAM_MEMBERS, {
        message: 'A team can contain at most 8 agents, including its coordinator.',
      }),
    plugins: z.array(pluginSchema),
    tools: toolSettingsSchema.optional(),
  })
  .strict()
  .superRefine((team, context) => {
    const memberIds = new Set(team.members.map((member) => member.id))
    const pluginIds = new Set(team.plugins.map((plugin) => plugin.id))
    if (memberIds.size !== team.members.length || pluginIds.size !== team.plugins.length) {
      context.addIssue({ code: 'custom', message: 'Member and Plugin IDs must be unique.' })
    }
    if (team.members.filter((member) => member.role === MEMBER_ROLE.coordinator).length !== 1) {
      context.addIssue({ code: 'custom', message: 'The team needs exactly one coordinator.' })
    }
    for (const member of team.members)
      if (member.settingsMode === 'explicit' && !member.provider)
        context.addIssue({
          code: 'custom',
          message: `${member.name}: explicit Agent settings require a Provider connection.`,
        })
    for (const reference of [
      ...team.defaults.plugins,
      ...team.members.flatMap((member) => member.plugins),
      ...team.members.flatMap((member) => member.excludedPlugins ?? []),
    ]) {
      if (!pluginIds.has(reference)) {
        context.addIssue({ code: 'custom', message: `Unknown Plugin: ${reference}` })
      }
    }
    for (const plugin of team.plugins) {
      if (plugin.type === PLUGIN_TYPE.mcp) {
        if (plugin.transport === MCP_TRANSPORT.stdio && !plugin.command.trim()) {
          context.addIssue({ code: 'custom', message: `${plugin.name} needs a command.` })
        }
        if (plugin.transport === MCP_TRANSPORT.http && !/^https?:\/\//.test(plugin.url)) {
          context.addIssue({ code: 'custom', message: `${plugin.name} needs an HTTP(S) URL.` })
        }
      }
    }
  })
export type TeamDefinition = z.infer<typeof teamSchema>
export type TeamMember = TeamDefinition['members'][number]
