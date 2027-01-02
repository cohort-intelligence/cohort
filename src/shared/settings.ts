import { z } from 'zod'
import { savedAgentTemplateSchema } from './agent-library'
import { providerProfileSchema } from './provider-profiles'
import { teamSchema } from './team-model'
import { PLUGIN_LIBRARY_LIMIT, pluginLibraryEntrySchema } from './plugin-library'

export const APPEARANCE = { system: 'system', light: 'light', dark: 'dark' } as const
export const appearanceSchema = z.enum(APPEARANCE)
export type AppearancePreference = z.infer<typeof appearanceSchema>
export type ColorScheme = Exclude<AppearancePreference, 'system'>

export const SURFACE_TRANSPARENCY = { min: 0, max: 70, default: 25 } as const
export const surfaceTransparencySchema = z
  .number()
  .int()
  .min(SURFACE_TRANSPARENCY.min)
  .max(SURFACE_TRANSPARENCY.max)

export const terminalFontFamilySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\x00-\x1f\x7f]+$/, 'Font family names cannot contain control characters.')

export const providerSettingsSchema = z
  .object({
    id: providerProfileSchema.shape.id,
    name: providerProfileSchema.shape.name,
    provider: providerProfileSchema.shape.provider,
  })
  .strict()
export type ProviderSettings = z.infer<typeof providerSettingsSchema>

export const globalSettingsSchema = z
  .object({
    version: z.literal(1),
    appearance: appearanceSchema.default(APPEARANCE.system),
    reduceTransparency: z.boolean().default(false),
    surfaceTransparency: surfaceTransparencySchema.default(SURFACE_TRANSPARENCY.default),
    checkForUpdatesOnStartup: z.boolean().default(true),
    terminalFontFamily: terminalFontFamilySchema.nullable().default(null),
    providers: z.array(providerSettingsSchema).max(1000).default([]),
    plugins: z.array(pluginLibraryEntrySchema).max(PLUGIN_LIBRARY_LIMIT).default([]),
    removedPlugins: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(160),
          pendingSkill: z.literal(true).optional(),
        }),
      )
      .optional(),
    agentLibraryInitialized: z.literal(true).optional(),
    agentTemplates: z.array(savedAgentTemplateSchema).max(1000).default([]),
  })
  .strict()
  .superRefine((settings, context) => {
    const ids = settings.agentTemplates.map((template) => template.id)
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: 'custom',
        path: ['agentTemplates'],
        message: 'Agent template IDs must be unique.',
      })
    if (new Set(settings.providers.map((profile) => profile.id)).size !== settings.providers.length)
      context.addIssue({
        code: 'custom',
        path: ['providers'],
        message: 'Provider IDs must be unique.',
      })
    if (new Set(settings.plugins.map((entry) => entry.plugin.id)).size !== settings.plugins.length)
      context.addIssue({
        code: 'custom',
        path: ['plugins'],
        message: 'Plugin library IDs must be unique.',
      })
  })
export type GlobalSettings = z.infer<typeof globalSettingsSchema>

export const repositorySettingsSchema = z
  .object({ version: z.literal(1), team: teamSchema })
  .strict()
export type RepositorySettings = z.infer<typeof repositorySettingsSchema>

export const settingsSnapshotSchema = z.object({
  global: globalSettingsSchema,
  globalPath: z.string().min(1),
  globalError: z.string().nullable(),
})
export type SettingsSnapshot = z.infer<typeof settingsSnapshotSchema>

export function defaultGlobalSettings(): GlobalSettings {
  return globalSettingsSchema.parse({ version: 1 })
}
