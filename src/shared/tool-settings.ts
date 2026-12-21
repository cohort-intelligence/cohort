import { z } from 'zod'

export const TOOL_PERMISSION = {
  auto: 'auto',
  ask: 'ask',
  askOnce: 'ask_once',
  deny: 'deny',
} as const
export const toolPermissionSchema = z.enum(TOOL_PERMISSION)
export type ToolPermission = z.infer<typeof toolPermissionSchema>
export const TOOL_MODE = { manual: 'manual', allowAll: 'allow_all' } as const
export const toolModeSchema = z.enum(TOOL_MODE)
export type ToolMode = z.infer<typeof toolModeSchema>
export const TOOL_GRANT_SCOPE = {
  once: 'once',
  discussion: 'discussion',
  project: 'project',
} as const
export const toolGrantScopeSchema = z.enum(TOOL_GRANT_SCOPE)
export type ToolGrantScope = z.infer<typeof toolGrantScopeSchema>
export const toolAuthorizationSourceSchema = toolGrantScopeSchema.or(
  z.enum([TOOL_MODE.allowAll, TOOL_PERMISSION.auto]),
)
export type ToolAuthorizationSource = z.infer<typeof toolAuthorizationSourceSchema>
export const toolApprovalRequestSchema = z.object({
  toolId: z.string().min(1).max(320),
  identity: z.string().min(1),
  scopes: z.array(toolGrantScopeSchema).min(1),
  defaultScope: toolGrantScopeSchema,
})
export type ToolApprovalRequest = z.infer<typeof toolApprovalRequestSchema>
export const toolPolicySchema = z.object({
  projectId: z.string(),
  discussionId: z.string().nullable(),
  mode: toolModeSchema,
  grants: z.array(
    z.object({
      toolId: z.string(),
      identity: z.string(),
      approvedAt: z.number(),
    }),
  ),
})
export type ToolPolicy = z.infer<typeof toolPolicySchema>
export const BUILTIN_PROVIDERS = ['filesystem', 'fetch', 'git', 'github', 'shell'] as const
export type BuiltinProvider = (typeof BUILTIN_PROVIDERS)[number]
const builtinProvidersSchema = z
  .array(z.enum(BUILTIN_PROVIDERS))
  .max(BUILTIN_PROVIDERS.length)
  .refine(
    (providers) => new Set(providers).size === providers.length,
    'Built-in providers must be unique.',
  )
export const agentToolSelectionSchema = z
  .object({
    builtins: builtinProvidersSchema.optional(),
    disabled: z
      .array(z.string().min(1).max(320))
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, 'Disabled tool IDs must be unique.')
      .optional(),
  })
  .strict()
export type AgentToolSelection = z.infer<typeof agentToolSelectionSchema>
export const toolSettingsSchema = z
  .object({
    builtins: builtinProvidersSchema,
    permissions: z.record(z.string().min(1).max(320), toolPermissionSchema),
  })
  .strict()
export type ToolSettings = z.infer<typeof toolSettingsSchema>

export function defaultToolSettings(): ToolSettings {
  return { builtins: [...BUILTIN_PROVIDERS], permissions: {} }
}

export const toolCatalogEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  defaultPermission: toolPermissionSchema,
  mcpPluginId: z.string().optional(),
})
export type ToolCatalogEntry = z.infer<typeof toolCatalogEntrySchema>
