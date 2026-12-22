import { lstat, opendir, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { hasErrorCode } from '../../../projects/project-files'
import { readUnlinkedFile } from '../../../storage/file-operations'
import type { CursorMessage, DiscoveryResult } from './protocol'

function validSegment(name: string) {
  return (
    name &&
    name !== '.' &&
    name !== '..' &&
    !/^\.git$/i.test(name) &&
    !/[\\:\0]/.test(name) &&
    !(process.platform === 'win32' && /[. ]$/.test(name))
  )
}

export async function projectDiscovery(directory: string, signal: AbortSignal) {
  const root = await realpath(directory)
  let bytesLeft = 4 * 1024 * 1024
  let entriesLeft = 1024
  const missing = { kind: 'missing' } as const

  async function list(directory: string, prefix: string, paths: string[]) {
    if (relative(directory, await realpath(directory))) return
    for await (const entry of await opendir(directory)) {
      signal.throwIfAborted()
      if (--entriesLeft < 0)
        throw new Error('Cursor instruction discovery exceeded 1024 directory entries.')
      if (!validSegment(entry.name) || entry.isSymbolicLink()) continue
      const path = `${prefix}/${entry.name}`
      if (entry.isDirectory()) await list(join(directory, entry.name), path, paths)
      else if (entry.isFile()) paths.push(path)
    }
  }

  return async ({
    path,
    operation,
  }: Pick<
    Extract<CursorMessage, { type: 'discovery' }>,
    'path' | 'operation'
  >): Promise<DiscoveryResult> => {
    signal.throwIfAborted()
    const parts = path === '/' || !path ? [] : path.slice(1).split('/')
    if ((path && !path.startsWith('/')) || !parts.every(validSegment)) return missing
    try {
      let file = root
      let entry = await lstat(root)
      for (const part of parts) {
        if (!entry.isDirectory()) return missing
        file = join(file, part)
        entry = await lstat(file)
        if (entry.isSymbolicLink()) return missing
      }
      if (relative(file, await realpath(file))) return missing
      if (entry.isDirectory()) {
        if (operation === 'stat') return { kind: 'directory' }
        if (operation !== 'list') return missing
        const paths: string[] = []
        await list(file, parts.length ? path : '', paths)
        return { kind: 'entries', paths }
      }
      if (!entry.isFile() || entry.nlink !== 1) return missing
      if (operation === 'stat') return { kind: 'file' }
      if (operation !== 'read') return missing
      if (entry.size > bytesLeft) throw new Error('Cursor instruction discovery exceeded 4 MiB.')
      bytesLeft -= entry.size
      const changed = 'Project instruction changed during Cursor discovery.'
      const bytes = await readUnlinkedFile(
        file,
        entry,
        entry.size,
        {
          linked: changed,
          invalid: changed,
          changedWhileOpening: changed,
          changedWhileReading: changed,
        },
        signal,
      )
      return { kind: 'content', text: bytes.toString('utf8') }
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return missing
      throw error
    }
  }
}
