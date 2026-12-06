import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

export const TASK_KINDS = ['bugfix', 'feature', 'refactor', 'investigation'] as const
export type TaskKind = (typeof TASK_KINDS)[number]

const taskSchema = z
  .object({
    kind: z.enum(TASK_KINDS),
    title: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(4_000),
  })
  .strict()

/**
 * One evaluation task. Its directory holds `project/` (the synthetic fixture the
 * Agent works in), `verify/` (tests the Agent never sees, copied in afterwards)
 * and `solution/` (an overlay proving the task can be solved).
 */
export interface EvalTask extends z.infer<typeof taskSchema> {
  id: string
  directory: string
}

export const tasksDirectory = fileURLToPath(new URL('./tasks', import.meta.url))

export async function loadTasks(only: readonly string[] = []): Promise<EvalTask[]> {
  const entries = await readdir(tasksDirectory, { withFileTypes: true })
  const ids = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const unknown = only.filter((id) => !ids.includes(id))
  if (unknown.length)
    throw new Error(`Unknown task: ${unknown.join(', ')}. Available: ${ids.join(', ')}`)
  return Promise.all(
    ids
      .filter((id) => !only.length || only.includes(id))
      .map(async (id) => {
        const directory = join(tasksDirectory, id)
        const definition: unknown = JSON.parse(await readFile(join(directory, 'task.json'), 'utf8'))
        return { ...taskSchema.parse(definition), id, directory }
      }),
  )
}
