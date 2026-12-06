import { z } from 'zod'
import { mcpIssueKindSchema, PLUGIN_LIBRARY_LIMIT, skillImportSourceSchema } from './plugin-library'

export const conversationMcpUrl = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    const url = URL.canParse(value) ? new URL(value) : null
    return url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  }, 'Use an HTTPS address without embedded credentials, query parameters or a fragment.')

export const CONVERSATION_MCP_AUTHORIZATION = 'COHORT_PLUGIN_AUTHORIZATION'

const memberId = z.string().min(1).max(160).optional()
const mcpService = z
  .object({
    url: conversationMcpUrl,
    name: z.string().trim().min(1).max(80),
    authentication: z.boolean().optional(),
  })
  .strict()
export function conversationMcpServiceKey(service: { name: string; url: string }): string {
  return JSON.stringify([service.name, service.url])
}

const mcpServices = z
  .array(mcpService)
  .min(2)
  .max(PLUGIN_LIBRARY_LIMIT)
  .refine(
    (services) => new Set(services.map(conversationMcpServiceKey)).size === services.length,
    'List each MCP service only once.',
  )
export const pluginProposalSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('skill'),
      source: skillImportSourceSchema,
      collection: z.boolean().optional(),
      memberId,
    })
    .strict(),
  z
    .object({
      ...mcpService.shape,
      type: z.literal('mcp'),
      memberId,
    })
    .strict(),
  z.object({ type: z.literal('mcp-batch'), services: mcpServices, memberId }).strict(),
])
export type PluginProposal = z.infer<typeof pluginProposalSchema>

export function isPluginBatch(proposal?: PluginProposal): boolean {
  return (
    proposal?.type === 'mcp-batch' || (proposal?.type === 'skill' && proposal.collection === true)
  )
}

// Runtime bridges require a top-level object schema. The handler validates the
// combination of fields against the discriminated union before recording it.
export const pluginProposalParameters = z
  .object({
    type: z.enum(['skill', 'mcp', 'mcp-batch']),
    memberId,
    source: skillImportSourceSchema.optional(),
    url: z.string().max(2048).optional(),
    name: z.string().max(80).optional(),
    authentication: z.boolean().optional(),
    collection: z.boolean().optional(),
    services: mcpServices.optional(),
  })
  .strict()

export const conversationPluginSetupSchema = z.object({
  proposal: pluginProposalSchema,
  result: z
    .object({
      pluginIds: z.array(z.string()).min(1).max(PLUGIN_LIBRARY_LIMIT),
      checked: z.boolean(),
      enableRequested: z.boolean(),
      enabled: z.boolean(),
      reused: z.number().int().positive().max(PLUGIN_LIBRARY_LIMIT).optional(),
      verified: z.number().int().nonnegative().max(PLUGIN_LIBRARY_LIMIT).optional(),
    })
    .optional(),
})

export const PLUGIN_CHOICE_LIMIT = 20
const pluginChoiceSchema = z.object({
  id: z.string().uuid(),
  at: z.number().int().nonnegative().max(8.64e15),
  action: z.enum([
    'add-to-library',
    'add-and-enable',
    'retry-enable',
    'check-connection',
    'save-credentials',
    'disable-tool',
    'remove-service',
  ]),
  outcome: z.enum([
    'added',
    'enabled',
    'added-not-enabled',
    'connection-verified',
    'connection-not-verified',
    'credentials-saved-verified',
    'credentials-saved-not-verified',
    'removed',
    'failed',
  ]),
  issue: mcpIssueKindSchema.optional(),
})
export type PluginChoice = z.infer<typeof pluginChoiceSchema>
export const pluginChoicesSchema = z.array(pluginChoiceSchema).max(PLUGIN_CHOICE_LIMIT)

export const mcpIssueSchema = z.object({
  pluginId: z.string().min(1).max(160),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  kind: mcpIssueKindSchema,
  tool: z.object({ id: z.string().min(1).max(320), name: z.string().min(1).max(256) }).optional(),
  check: z.object({ ready: z.boolean(), kind: mcpIssueKindSchema.optional() }).optional(),
  removed: z.boolean().optional(),
})
export type McpIssue = z.infer<typeof mcpIssueSchema>
