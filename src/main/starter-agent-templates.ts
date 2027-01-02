import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { z } from 'zod'
import { agentTemplateSchema, type AgentTemplate } from '../shared/agent-library'
import { errorMessage } from '../shared/contracts/errors'
import { readBoundedUtf8 } from './storage/file-operations'

const { name, description, prompt, plugins } = agentTemplateSchema.shape
const definition = z.strictObject({
  name,
  description: description.default(''),
  instructions: prompt,
  plugins: plugins.default([]),
})

export async function starterAgentTemplates(
  directory = fileURLToPath(new URL('../../resources/agents/builtin/', import.meta.url)),
): Promise<AgentTemplate[]> {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
    .map((entry) => entry.name)
    .sort()
  const templates: AgentTemplate[] = []
  for (const file of files) {
    try {
      const source = await readBoundedUtf8(join(directory, file), 1024 * 1024)
      if (source === null) throw new Error('File not found.')
      const { instructions, ...fields } = definition.parse(parse(source, { maxAliasCount: 0 }))
      templates.push({
        ...fields,
        prompt: instructions,
        id: randomUUID(),
        revision: 1,
        builtinId: file.slice(0, -'.yaml'.length),
      })
    } catch (error) {
      throw new Error(`Invalid starter Agent template ${file}: ${errorMessage(error)}`, {
        cause: error,
      })
    }
  }
  return templates
}
