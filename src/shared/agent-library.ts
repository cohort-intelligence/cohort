import { z } from 'zod'
import { id, text } from './contracts/fields'
import { PLUGIN_LIBRARY_LIMIT } from './plugin-library'
import { teamSchema } from './team-model'
import { PLUGIN_TYPE, TEAM_LIMITS } from './team-values'

const member = teamSchema.shape.members.element.shape
const pluginReferenceSchema = z.strictObject({
  id: id.regex(/\S/),
  name: text.max(TEAM_LIMITS.pluginName),
  type: z.enum(PLUGIN_TYPE),
})

export const agentTemplateSchema = z.strictObject({
  id: z.uuidv4(),
  revision: z.int().nonnegative(),
  builtinId: id.optional(),
  name: member.name,
  description: z.string().trim().max(2000),
  prompt: member.prompt,
  plugins: z
    .array(pluginReferenceSchema)
    .max(PLUGIN_LIBRARY_LIMIT)
    .refine(
      (plugins) => new Set(plugins.map((plugin) => plugin.id)).size === plugins.length,
      'Plugin IDs must be unique.',
    ),
})
export type AgentTemplate = z.infer<typeof agentTemplateSchema>

export const savedAgentTemplateSchema = agentTemplateSchema.extend({ revision: z.int().positive() })
