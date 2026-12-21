import { lstat, mkdir, opendir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { hasErrorCode } from '../../projects/project-files'
import { readUnlinkedFile } from '../../storage/file-operations'

const MAX_BYTES = 4 * 1024 * 1024
const MAX_RULE_ENTRIES = 1024

async function optionalEntry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return undefined
    throw error
  }
}

// Expose passive files, not project configuration, to a native instruction resolver.
export async function stageInstructionWorkspace(
  source: string,
  destination: string,
  layout: {
    files: readonly string[]
    rules?: readonly string[]
    recursiveRules?: boolean
  },
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted()
  const root = await realpath(source)
  let bytesLeft = MAX_BYTES
  let ruleEntries = 0
  const checkedDirectories = new Set([root])
  const checkDirectory = async (directory: string): Promise<boolean> => {
    if (checkedDirectories.has(directory)) return true
    if (!(await checkDirectory(dirname(directory)))) return false
    const entry = await optionalEntry(directory)
    if (!entry) return false
    if (!entry.isDirectory() || relative(directory, await realpath(directory)))
      throw new Error(
        `Expected an unlinked project instruction directory: ${relative(root, directory)}`,
      )
    checkedDirectories.add(directory)
    return true
  }
  const copy = async (path: string) => {
    signal.throwIfAborted()
    const file = join(root, path)
    if (!(await checkDirectory(dirname(file)))) return
    const entry = await optionalEntry(file)
    if (!entry) return
    const changed = `Project instruction file changed while staging: ${path}`
    const bytes = await readUnlinkedFile(
      file,
      entry,
      bytesLeft,
      {
        linked: `Project instruction files cannot be linked: ${path}`,
        invalid: `Expected a regular instruction file within the 4 MiB staging limit: ${path}`,
        changedWhileOpening: changed,
        changedWhileReading: changed,
      },
      signal,
    )
    bytesLeft -= bytes.length
    const target = join(destination, path)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
  }
  const rules = [...(layout.rules ?? [])]
  await mkdir(destination, { recursive: true, mode: 0o700 })
  for (const path of layout.files) await copy(path)
  while (rules.length) {
    signal.throwIfAborted()
    const directory = join(root, rules.pop()!)
    if (!(await checkDirectory(directory))) continue
    for await (const child of await opendir(directory)) {
      signal.throwIfAborted()
      if (++ruleEntries > MAX_RULE_ENTRIES)
        throw new Error(
          `Project instruction rule directories are limited to ${MAX_RULE_ENTRIES} entries.`,
        )
      const childPath = relative(root, join(directory, child.name))
      if (child.isDirectory()) {
        if (layout.recursiveRules) rules.push(childPath)
      } else if (child.name.endsWith('.md')) await copy(childPath)
    }
  }
  signal.throwIfAborted()
}
