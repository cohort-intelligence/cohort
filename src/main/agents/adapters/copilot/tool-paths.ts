import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { confinedPath } from '../../../approvals/permissions'

const PATH_ARGUMENTS = new Set([
  'path',
  'paths',
  'file_path',
  'fileName',
  'file_path_or_directory',
  'directory',
  'directories',
  'cwd',
  'root',
  'root_path',
  'file',
  'files',
])

export async function checkToolPaths(
  directory: string,
  args: unknown,
  name: string,
): Promise<void> {
  if (!args || typeof args !== 'object') return
  const check = async (value: unknown): Promise<void> => {
    if (typeof value === 'string') await confinedPath(directory, value)
    else if (Array.isArray(value)) for (const item of value) await check(item)
    else throw new Error('A tool path must be a string or a list of strings.')
  }
  for (const [key, value] of Object.entries(args)) {
    if (PATH_ARGUMENTS.has(key)) await check(value)
    else if (
      (name === 'glob' && key === 'pattern') ||
      (['grep', 'glob'].includes(name) &&
        ['include', 'glob', 'include_glob', 'file_pattern'].includes(key))
    )
      await check(value)
    else if (value && typeof value === 'object') await checkToolPaths(directory, value, name)
  }
  if (name === 'grep' || name === 'glob') {
    // Recursive SDK searches can follow links without per-file permission requests.
    const search = async (root: string): Promise<void> => {
      if (!(await stat(root)).isDirectory()) return
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.name.toLowerCase() === '.git') continue
        const path = join(root, entry.name)
        if (entry.isSymbolicLink()) await confinedPath(directory, path)
        else if (entry.isDirectory()) await search(path)
      }
    }
    const path = Reflect.get(args, 'path')
    await search(await confinedPath(directory, typeof path === 'string' ? path : '.'))
  }
}
