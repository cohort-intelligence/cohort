import { z } from 'zod'
import { pluginSchema } from './team-model'

export const PLUGIN_LIBRARY_LIMIT = 1000
export const PLUGIN_CREDENTIAL_FIELDS_LIMIT = 100
export const SKILL_PREVIEW_UNAVAILABLE =
  'The Skill preview is no longer available. Refresh the preview to continue.'
export const pluginCredentialsSchema = z
  .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().min(1).max(65536))
  .refine(
    (values) => Object.keys(values).length <= PLUGIN_CREDENTIAL_FIELDS_LIMIT,
    'Too many credential fields.',
  )

export const mcpPluginSchema = pluginSchema.options[1].superRefine((plugin, context) => {
  if (plugin.transport === 'stdio' && !plugin.command.trim())
    context.addIssue({ code: 'custom', message: 'Enter a command for the local tool service.' })
  if (plugin.transport === 'http') {
    let url: URL
    try {
      url = new URL(plugin.url)
    } catch {
      context.addIssue({ code: 'custom', message: 'Enter a valid HTTP(S) service address.' })
      return
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
      context.addIssue({
        code: 'custom',
        message: 'Use an HTTP(S) address without embedded credentials or a fragment.',
      })
    if (
      [...url.searchParams.keys()].some((key) => /token|secret|password|api.?key|auth/i.test(key))
    )
      context.addIssue({
        code: 'custom',
        message: 'Keep credentials out of the service address. Use a header instead.',
      })
  }
})
export type McpPlugin = z.infer<typeof mcpPluginSchema>

export const toolImportOriginSchema = z
  .object({
    toolId: z.string().min(1).max(80),
    label: z.string().min(1).max(160),
    scope: z.enum(['user', 'project', 'manual']),
    location: z.string().min(1).max(4096),
  })
  .strict()
export type ToolImportOrigin = z.infer<typeof toolImportOriginSchema>

export const pluginVersionSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f\x7f]+$/)

export const pluginSourceSchema = z
  .object({
    type: z.enum(['local', 'github', 'manual']),
    location: z.string().min(1).max(4096),
    revision: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
    subdirectory: z.string().max(4096).optional(),
    ref: z.string().min(1).max(1024).optional(),
    skillContentHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    importedFrom: z
      .object({
        key: z.string().regex(/^[a-f0-9]{64}$/),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        origins: z.array(toolImportOriginSchema).min(1).max(16),
        project: z
          .strictObject({
            directory: z.string().min(1).max(4096),
            root: z.string().min(1).max(4096),
          })
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
export const pluginLibraryEntrySchema = z
  .object({
    plugin: pluginSchema,
    source: pluginSourceSchema,
    addedAt: z.number().nonnegative(),
    skillDescription: z.string().max(2000).optional(),
    version: pluginVersionSchema.optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    if (entry.plugin.type !== 'mcp') return
    const parsed = mcpPluginSchema.safeParse(entry.plugin)
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        context.addIssue({ ...issue, path: ['plugin', ...issue.path] })
  })
export type PluginLibraryEntry = z.infer<typeof pluginLibraryEntrySchema>

export function pluginVersionLabel(entry: Pick<PluginLibraryEntry, 'version' | 'source'>): string {
  return entry.version ?? entry.source.revision?.slice(0, 5) ?? 'Unversioned'
}

export const pluginTargetSchema = z
  .object({
    projectId: z.string().min(1).max(160),
    memberId: z.string().min(1).max(160),
  })
  .strict()
export type PluginTarget = z.infer<typeof pluginTargetSchema>

export const pluginImportResultSchema = z.object({
  requestId: z.string().uuid(),
  pluginIds: z.array(z.string()).max(PLUGIN_LIBRARY_LIMIT),
})
export type PluginImportResult = z.infer<typeof pluginImportResultSchema>

export const skillImportSourceSchema = z
  .object({ type: z.enum(['local', 'github']), value: z.string().trim().min(1).max(4096) })
  .strict()
export type SkillImportSource = z.infer<typeof skillImportSourceSchema>
export const skillImportPreviewSchema = z.object({
  id: z.string().uuid(),
  skills: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      description: z.string(),
      source: z.string(),
      revision: z.string().optional(),
      subdirectory: z.string().optional(),
      existingPluginId: z.string().optional(),
      files: z.array(z.string()),
      scripts: z.array(z.string()),
    }),
  ),
})
export type SkillImportPreview = z.infer<typeof skillImportPreviewSchema>

export const mcpIssueKindSchema = z.enum([
  'credentials-required',
  'credentials-rejected',
  'insufficient-scope',
  'forbidden',
  'unavailable',
  'tool-error',
])
export type McpIssueKind = z.infer<typeof mcpIssueKindSchema>

export const MCP_ISSUE_MESSAGE: Record<McpIssueKind, string> = {
  'credentials-required': 'This service needs valid credentials.',
  'credentials-rejected': 'The service did not accept the current credentials.',
  'insufficient-scope': 'The service requires permissions that the current credential lacks.',
  forbidden: 'The service denied access.',
  unavailable: 'The service could not be reached or did not respond as expected.',
  'tool-error': 'The MCP tool reported a failure. The action was not retried.',
}

export const pluginCheckSchema = z.object({
  id: z.string(),
  status: z.enum([
    'unchecked',
    'ready',
    'configuration-required',
    'missing-dependency',
    'connection-failed',
  ]),
  issue: mcpIssueKindSchema.optional(),
  message: z.string(),
  checkedAt: z.number().optional(),
  version: pluginVersionSchema.optional(),
  tools: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
})
export type PluginCheck = z.infer<typeof pluginCheckSchema>
export const pluginCredentialNamesSchema = z.record(z.string(), z.array(z.string()))

export function pluginEnvironmentNames(plugin: McpPlugin): string[] {
  return [
    ...new Set(
      plugin.transport === 'http'
        ? Object.values(plugin.headerEnvironment ?? {})
        : plugin.environment,
    ),
  ]
}
