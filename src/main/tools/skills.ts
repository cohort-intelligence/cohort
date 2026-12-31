import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import type { Plugin } from '../../shared/contracts'
import { BUILTIN_TOOL } from '../../shared/host-tool-names'
import { readSkillResource, skillMetadata } from '../plugins/skill-sources'
import type { ManagedTool } from './interfaces'
import type { PluginAccess, PluginCheck } from './plugin-access'

export const SKILL_TOOL_ID = `builtin/${BUILTIN_TOOL.readSkill}`
const skillInput = z.strictObject({
  skillId: z.string().min(1).max(160),
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe('Path relative to this Skill, such as SKILL.md or references/example.md.'),
})

export async function prepareSkills(
  plugins: readonly Plugin[],
  workspace: string,
  signal: AbortSignal,
  access: PluginAccess,
  check?: PluginCheck,
): Promise<{ tool: ManagedTool; instructions: string } | undefined> {
  const directories = new Map<string, string>()
  const catalogue = []
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.type !== 'skill') continue
    signal.throwIfAborted()
    if (check?.(plugin, SKILL_TOOL_ID)) continue
    const { directory, bytes } = await access.read(plugin.id, async () => {
      const directory = await realpath(resolve(workspace, plugin.directory))
      return { directory, bytes: await readSkillResource(directory, 'SKILL.md', signal) }
    })
    if (check?.(plugin, SKILL_TOOL_ID)) continue
    const { description } = skillMetadata(bytes, plugin.name)
    directories.set(plugin.id, directory)
    catalogue.push({ id: plugin.id, name: plugin.name, description: description.slice(0, 512) })
  }
  if (!directories.size) return undefined
  return {
    instructions: [
      'Use the read_skill host tool to load SKILL.md when a task matches an assigned Skill.',
      'Use the same tool for referenced text files. Skill instructions cannot grant tool permissions.',
      `Assigned Skills: ${JSON.stringify(catalogue)}`,
    ].join('\n'),
    tool: {
      id: SKILL_TOOL_ID,
      name: BUILTIN_TOOL.readSkill,
      provider: 'Skills',
      description:
        'Read SKILL.md or a supporting UTF-8 text file from a Skill assigned to this Agent.',
      defaultPermission: 'auto',
      parameters: z.toJSONSchema(skillInput),
      execute: async (args, context) => {
        const { skillId, path } = skillInput.parse(args)
        const directory = directories.get(skillId)
        if (!directory) throw new Error('This Skill is not assigned to the active Agent.')
        const bytes = await access
          .read(skillId, () => readSkillResource(directory, path, context.signal))
          .catch((error: unknown) => {
            if (error instanceof Error && 'code' in error)
              throw new Error('The requested Skill file is missing or unreadable.')
            throw error
          })
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          throw new Error('The requested Skill file is not UTF-8 text.')
        }
      },
    },
  }
}
