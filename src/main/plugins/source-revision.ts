import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import { hasErrorCode, isWithin, runGit } from '../projects/project-files'

export function gitBlobHash(content: Buffer): string {
  return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
}

export async function sourceRevisionReader(
  directory: string,
  signal: AbortSignal,
  configurationFile?: string,
): Promise<
  ((location: string, files: ReadonlyMap<string, string>) => string | undefined) | undefined
> {
  signal.throwIfAborted()
  let head: string
  try {
    head = await runGit(directory, ['rev-parse', '--show-toplevel', '--verify', 'HEAD'], {
      maxBuffer: 16_384,
      signal,
    })
  } catch (error) {
    signal.throwIfAborted()
    if (
      hasErrorCode(error, 'ENOENT') ||
      (hasErrorCode(error, 128) &&
        /not a git repository|needed a single revision/i.test(String(error)))
    )
      return undefined
    throw error
  }
  const [root, revision] = head.trimEnd().split(/\r?\n/)
  if (!root || !revision || !/^[a-f0-9]{40}$/.test(revision) || !isWithin(root, directory))
    return undefined
  const subdirectory = relative(root, directory).replace(/\\/g, '/')
  const path = [subdirectory, configurationFile].filter(Boolean).join('/') || '.'
  let observed: string
  try {
    observed = await runGit(
      root,
      ['--literal-pathspecs', 'ls-tree', '-r', '-z', revision, '--', path],
      {
        maxBuffer: 2 * 1024 * 1024,
        signal,
      },
    )
  } catch (error) {
    if (hasErrorCode(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return undefined
    throw error
  }
  const blobs = new Map(
    observed.split('\0').flatMap((record) => {
      const match = /^(?:100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(record)
      return match ? [[match[2]!, match[1]!] as const] : []
    }),
  )
  return (location, files) => {
    const folder = relative(root, location).replace(/\\/g, '/')
    const prefix = folder ? `${folder}/` : ''
    let matched = 0
    for (const [path, hash] of blobs) {
      if (!path.startsWith(prefix)) continue
      if (files.get(path.slice(prefix.length)) !== hash) return undefined
      matched++
    }
    return matched === files.size ? revision : undefined
  }
}
