import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, relative } from 'node:path'
import type { z } from 'zod'
import { hasErrorCode } from '../projects/project-files'

export class OperationQueue {
  private readonly pending = new Map<string, Promise<void>>()

  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = this.wait(key).then(operation)
    // Settle only the queue tail; the caller still receives the original rejection.
    const settled = result.then(
      () => {},
      () => {},
    )
    this.pending.set(key, settled)
    void settled.then(() => {
      if (this.pending.get(key) === settled) this.pending.delete(key)
    })
    return result
  }

  wait(key: string): Promise<void> {
    return this.pending.get(key) ?? Promise.resolve()
  }
}

export async function atomicWrite(
  path: string,
  content: string,
  mapWriteError?: (error: unknown) => Error,
): Promise<void> {
  const staging = `${path}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(staging, content, { mode: 0o600, flag: 'wx' })
    await rename(staging, path)
  } catch (error) {
    throw mapWriteError ? mapWriteError(error) : error
  } finally {
    await rm(staging, { force: true })
  }
}

export type ReadBoundedUtf8Options = {
  maxBytesMessage?: string
  changedMessage?: string
  requireExactSize?: boolean
}

export async function readUnlinkedFile(
  path: string,
  entry: Stats,
  maxBytes: number,
  messages: {
    linked: string
    invalid: string
    changedWhileOpening: string
    changedWhileReading: string
  },
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted()
  if (entry.isSymbolicLink() || entry.nlink > 1 || relative(path, await realpath(path)))
    throw new Error(messages.linked)
  if (!entry.isFile() || entry.size > maxBytes) throw new Error(messages.invalid)
  const isSameFile = (info: Stats) =>
    info.isFile() &&
    info.dev === entry.dev &&
    info.ino === entry.ino &&
    info.nlink === entry.nlink &&
    info.size === entry.size &&
    info.mtimeMs === entry.mtimeMs
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    if (!isSameFile(await handle.stat())) throw new Error(messages.changedWhileOpening)
    signal?.throwIfAborted()
    const bytes = Buffer.alloc(entry.size + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (
      bytesRead !== entry.size ||
      !isSameFile(await lstat(path)) ||
      relative(path, await realpath(path))
    )
      throw new Error(messages.changedWhileReading)
    signal?.throwIfAborted()
    return bytes.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

export async function readBoundedUtf8(
  path: string,
  maxBytes: number,
  options: ReadBoundedUtf8Options = {},
): Promise<string | null> {
  const {
    maxBytesMessage = `File exceeds ${maxBytes} bytes: ${path}`,
    changedMessage = `File changed while reading: ${path}`,
    requireExactSize = true,
  } = options
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'r')
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return null
    throw error
  }
  try {
    const { size } = await handle.stat()
    if (size > maxBytes) throw new Error(maxBytesMessage)
    const buffer = Buffer.alloc(size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (requireExactSize) {
      if (bytesRead !== size) throw new Error(changedMessage)
    } else if (bytesRead > maxBytes) {
      throw new Error(maxBytesMessage)
    }
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

export async function commitWithRollback<T>(
  writePrimary: () => Promise<void>,
  commitSecondary: () => Promise<T>,
  rollbackPrimary: () => Promise<void>,
  onRollbackFailure: (primaryError: unknown, rollbackError: unknown) => Error,
): Promise<T> {
  await writePrimary()
  try {
    return await commitSecondary()
  } catch (error) {
    try {
      await rollbackPrimary()
    } catch (rollbackError) {
      throw onRollbackFailure(error, rollbackError)
    }
    throw error
  }
}

export function parseIgnoringUnknownKeys<T>(schema: z.ZodType<T>, input: unknown): T {
  let current = structuredClone(input)
  for (let pass = 0; pass < 32; pass++) {
    const result = schema.safeParse(current)
    if (result.success) return result.data
    const unknown = result.error.issues.filter(
      (issue): issue is Extract<typeof issue, { code: 'unrecognized_keys' }> =>
        issue.code === 'unrecognized_keys' && issue.keys.length > 0,
    )
    if (!unknown.length) throw result.error
    let removed = false
    for (const issue of unknown) {
      let target: unknown = current
      for (const segment of issue.path) {
        if (target === null || typeof target !== 'object') {
          target = undefined
          break
        }
        target = Reflect.get(target, segment)
      }
      if (target && typeof target === 'object' && !Array.isArray(target)) {
        for (const key of issue.keys) {
          if (Object.hasOwn(target, key)) {
            delete (target as Record<string, unknown>)[key]
            removed = true
          }
        }
      }
    }
    if (!removed) throw result.error
  }
  return schema.parse(current)
}
