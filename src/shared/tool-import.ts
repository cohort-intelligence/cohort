import { z } from 'zod'
import { PLUGIN_LIBRARY_LIMIT, toolImportOriginSchema } from './plugin-library'

export const TOOL_IMPORT_PREVIEW_UNAVAILABLE =
  'This import preview is no longer available. Scan your sources again.'
export const toolImportKindSchema = z.enum(['skill', 'mcp'])
const toolImportSourceRootSchema = z.object({ directory: z.string(), label: z.string() }).strict()
export type ToolImportSourceRoot = z.infer<typeof toolImportSourceRootSchema>
export const toolImportSourceSchema = z
  .object({
    id: z.string().uuid(),
    toolId: z.string().min(1).max(80),
    label: z.string(),
    scope: z.enum(['user', 'project', 'manual']),
    location: z.string(),
    displayPath: z
      .object({ root: toolImportSourceRootSchema, relative: z.string() })
      .strict()
      .nullable(),
    status: z.enum(['detected', 'not-found', 'error']),
    kinds: z.array(toolImportKindSchema),
    message: z.string().optional(),
    defaultSelected: z.boolean().optional(),
  })
  .strict()
export type ToolImportSource = z.infer<typeof toolImportSourceSchema>
export const toolImportCatalogueSchema = z
  .object({
    tools: z.array(z.object({ id: z.string(), label: z.string() }).strict()),
    sources: z.array(toolImportSourceSchema),
  })
  .strict()
export type ToolImportCatalogue = z.infer<typeof toolImportCatalogueSchema>

export const toolImportCandidateSchema = z
  .object({
    id: z.string().uuid(),
    identity: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    kind: toolImportKindSchema,
    name: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    origins: z.array(toolImportOriginSchema),
    duplicate: z.enum(['new', 'existing', 'changed']),
    availability: z.enum(['importable', 'configuration-required', 'unsupported']),
    warnings: z.array(z.string()),
    files: z.array(z.string()),
    scripts: z.array(z.string()),
    credentialNames: z.array(z.string()),
    availableCredentialNames: z.array(z.string()),
    connection: z
      .object({
        transport: z.enum(['stdio', 'http']),
        command: z.string(),
        args: z.array(z.string()),
        url: z.string(),
        cwd: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
export type ToolImportCandidate = z.infer<typeof toolImportCandidateSchema>
export const toolImportPreviewSchema = z
  .object({
    id: z.string().uuid(),
    candidates: z.array(toolImportCandidateSchema).max(PLUGIN_LIBRARY_LIMIT),
    issues: z.array(z.object({ sourceId: z.string(), message: z.string() }).strict()),
  })
  .strict()
export type ToolImportPreview = z.infer<typeof toolImportPreviewSchema>

export const toolImportRequestSchema = z
  .object({
    requestId: z.string().uuid(),
    sourceIds: z.array(z.string().uuid()).min(1).max(200),
  })
  .strict()
export type ToolImportRequest = z.infer<typeof toolImportRequestSchema>
export const toolImportSelectionSchema = z
  .object({
    kind: toolImportKindSchema,
    projectId: z.string().min(1).max(160).optional(),
  })
  .strict()
export type ToolImportSelection = z.infer<typeof toolImportSelectionSchema>
export const toolImportCommitSchema = z
  .object({
    previewId: z.string().uuid(),
    selected: z.array(z.string().uuid()).min(1).max(PLUGIN_LIBRARY_LIMIT),
    copyConfiguredValues: z.array(z.string().uuid()).max(PLUGIN_LIBRARY_LIMIT).default([]),
  })
  .strict()
export type ToolImportCommit = z.infer<typeof toolImportCommitSchema>

const toolImportEntrySchema = z
  .object({
    candidateId: z.string().uuid(),
    pluginId: z.string(),
    name: z.string(),
    kind: toolImportKindSchema,
  })
  .strict()

export const toolImportProgressSchema = z
  .object({
    previewId: z.string().uuid(),
    status: z.enum(['importing', 'complete', 'failed']),
    total: z.number().int().nonnegative(),
    imported: z.array(toolImportEntrySchema),
    resolved: z.array(toolImportEntrySchema),
    skipped: z.array(z.string().uuid()),
    message: z.string(),
  })
  .strict()
export type ToolImportProgress = z.infer<typeof toolImportProgressSchema>
