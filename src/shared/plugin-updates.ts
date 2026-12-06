import { z } from 'zod'
import { PLUGIN_LIBRARY_LIMIT } from './plugin-library'

export const pluginUpdateRequestSchema = z
  .strictObject({
    id: z.string().uuid(),
    pluginId: z.string().min(1).max(160).optional(),
    githubRef: z.string().trim().min(1).max(1024).optional(),
  })
  .refine(({ githubRef, pluginId }) => !githubRef || !!pluginId)
export type PluginUpdateRequest = z.infer<typeof pluginUpdateRequestSchema>

const row = {
  id: z.string(),
  name: z.string(),
}
const item = z.strictObject({
  ...row,
  status: z.enum(['ready', 'current', 'skipped', 'failed']),
  currentVersion: z.string(),
  nextVersion: z.string().optional(),
  message: z.string(),
  connectionChanged: z.boolean().optional(),
  changes: z.array(z.string()).max(24),
  affected: z.array(z.string()).max(20),
  preserved: z.array(z.string()).max(20),
})
export type PluginUpdateItem = z.infer<typeof item>
export const pluginUpdatePreviewSchema = z.array(item).max(PLUGIN_LIBRARY_LIMIT)
export const pluginUpdateResultsSchema = z
  .array(z.strictObject({ ...row, status: z.enum(['updated', 'failed']), message: z.string() }))
  .max(PLUGIN_LIBRARY_LIMIT)
export type PluginUpdateResult = z.infer<typeof pluginUpdateResultsSchema>[number]
export type PluginUpdatePreview = z.infer<typeof pluginUpdatePreviewSchema>

export const PLUGIN_UPDATE_PREVIEW_UNAVAILABLE =
  'This update review is no longer available. Check for updates again.'

export function canUpdatePlugin(entry: {
  plugin: { type: 'skill' } | { type: 'mcp'; transport: 'http' | 'stdio' }
  source: { type: string; importedFrom?: unknown }
}): boolean {
  return entry.plugin.type === 'skill'
    ? entry.source.type !== 'manual'
    : entry.plugin.transport === 'http' || !!entry.source.importedFrom
}
