import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { hasErrorCode, isWithin } from '../../projects/project-files'
import { atomicWrite, OperationQueue } from '../../storage/file-operations'
import type { StoragePaths } from '../../storage/paths'
import { ToolFailure } from '../errors'

export const SESSION_FILE_LIMITS = {
  maxFileBytes: 4 * 1024 * 1024,
  maxSessionBytes: 64 * 1024 * 1024,
  maxFiles: 200,
  maxPathLength: 240,
  maxDepth: 12,
} as const

export type SessionFileLimits = {
  maxFileBytes: number
  maxSessionBytes: number
  maxFiles: number
  maxPathLength: number
  maxDepth: number
}

export interface SessionFileEntry {
  path: string
  type: 'file' | 'directory'
  bytes?: number
}

const WINDOWS_RESERVED_SEGMENT = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

function validateRelativePath(
  input: string,
  allowEmpty: boolean,
  limits: SessionFileLimits,
): string[] {
  if (typeof input !== 'string')
    throw new ToolFailure('Session file path must be a string.', 'SESSION_FILE_PATH_INVALID')
  if (/[\u0000-\u001f\u007f]/.test(input))
    throw new ToolFailure(
      'Session file path cannot contain control characters.',
      'SESSION_FILE_PATH_INVALID',
    )
  if (input.length > limits.maxPathLength)
    throw new ToolFailure(
      `Session file path exceeds ${limits.maxPathLength} characters.`,
      'SESSION_FILE_PATH_INVALID',
    )
  const normalized = allowEmpty ? input.replace(/[/\\]+$/, '') : input
  if (normalized === '' || normalized === '.') {
    if (allowEmpty) return []
    throw new ToolFailure(
      'Provide a relative file path inside session storage.',
      'SESSION_FILE_PATH_INVALID',
    )
  }
  if (
    isAbsolute(normalized) ||
    normalized.startsWith('/') ||
    normalized.startsWith('\\') ||
    /^[A-Za-z]:/.test(normalized)
  )
    throw new ToolFailure(
      'Session file paths must be relative to the session scratch directory.',
      'SESSION_FILE_PATH_INVALID',
    )
  const segments = normalized.split(/[/\\]/)
  if (segments.length > limits.maxDepth)
    throw new ToolFailure(
      `Session file path exceeds maximum nesting depth of ${limits.maxDepth}.`,
      'SESSION_FILE_PATH_INVALID',
    )
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..')
      throw new ToolFailure(
        'Session file path cannot contain ".", ".." or empty segments.',
        'SESSION_FILE_PATH_INVALID',
      )
    if (segment.endsWith('.') || segment.endsWith(' ') || WINDOWS_RESERVED_SEGMENT.test(segment))
      throw new ToolFailure(
        `Session file path segment "${segment}" is not permitted.`,
        'SESSION_FILE_PATH_INVALID',
      )
  }
  return segments
}

export class SessionFileStore {
  private readonly queue = new OperationQueue()

  constructor(
    readonly paths: StoragePaths,
    readonly limits: SessionFileLimits = SESSION_FILE_LIMITS,
  ) {}

  async ensureDirectory(sessionId: string): Promise<string> {
    const root = this.paths.sessionScratch(sessionId)
    await mkdir(root, { recursive: true, mode: 0o700 })
    return realpath(root)
  }

  private async resolveConfined(
    sessionId: string,
    relativePath: string,
    allowEmpty = false,
  ): Promise<{ canonicalRoot: string; target: string; relativePath: string }> {
    const segments = validateRelativePath(relativePath, allowEmpty, this.limits)
    const canonicalRoot = await this.ensureDirectory(sessionId)
    if (segments.length === 0) return { canonicalRoot, target: canonicalRoot, relativePath: '' }

    let current = canonicalRoot
    let deepestExisting = canonicalRoot
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!
      current = resolve(current, segment)
      if (!isWithin(canonicalRoot, current) || current === canonicalRoot)
        throw new ToolFailure(
          'Session file path resolves outside session storage.',
          'SESSION_FILE_PATH_INVALID',
        )
      try {
        const info = await lstat(current)
        if (info.isSymbolicLink())
          throw new ToolFailure(
            'Symbolic links are not allowed in session storage.',
            'SESSION_FILE_SYMLINK',
          )
        if (index < segments.length - 1 && !info.isDirectory())
          throw new ToolFailure(
            `Parent path "${segments.slice(0, index + 1).join('/')}" is not a directory.`,
            'SESSION_FILE_NOT_DIRECTORY',
          )
        deepestExisting = current
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) break
        throw error
      }
    }

    const canonicalAncestor = await realpath(deepestExisting)
    if (!isWithin(canonicalRoot, canonicalAncestor))
      throw new ToolFailure(
        'Session file path resolves outside session storage through a symbolic link.',
        'SESSION_FILE_SYMLINK',
      )

    const target = resolve(canonicalRoot, ...segments)
    if (!isWithin(canonicalRoot, target) || target === canonicalRoot)
      throw new ToolFailure(
        'Session file path resolves outside session storage.',
        'SESSION_FILE_PATH_INVALID',
      )

    return { canonicalRoot, target, relativePath: segments.join('/') }
  }

  private async measureUsage(
    canonicalRoot: string,
    excludeTarget?: string,
  ): Promise<{ files: number; bytes: number }> {
    let files = 0
    let bytes = 0
    const walk = async (directory: string): Promise<void> => {
      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) return
        throw error
      }
      for (const entry of entries) {
        const full = join(directory, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.isFile()) {
          if (excludeTarget && full === excludeTarget) continue
          const info = await lstat(full)
          if (info.isSymbolicLink() || !info.isFile()) continue
          files += 1
          bytes += info.size
        }
      }
    }
    await walk(canonicalRoot)
    return { files, bytes }
  }

  async list(
    sessionId: string,
    subdir = '',
  ): Promise<{ directory: string; entries: SessionFileEntry[] }> {
    const { canonicalRoot, target, relativePath } = await this.resolveConfined(
      sessionId,
      subdir,
      true,
    )
    const entries: SessionFileEntry[] = []
    let rootInfo
    try {
      rootInfo = await lstat(target)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT'))
        throw new ToolFailure(
          `Session directory "${relativePath}" does not exist.`,
          'SESSION_FILE_NOT_FOUND',
        )
      throw error
    }
    if (rootInfo.isSymbolicLink())
      throw new ToolFailure(
        'Symbolic links are not allowed in session storage.',
        'SESSION_FILE_SYMLINK',
      )
    if (!rootInfo.isDirectory())
      throw new ToolFailure(
        `Session path "${relativePath}" is not a directory.`,
        'SESSION_FILE_NOT_DIRECTORY',
      )

    const walk = async (directory: string, prefix: string): Promise<void> => {
      const items = await readdir(directory, { withFileTypes: true })
      items.sort((a, b) => a.name.localeCompare(b.name))
      for (const item of items) {
        if (item.isSymbolicLink()) continue
        const full = join(directory, item.name)
        const itemPath = prefix ? `${prefix}/${item.name}` : item.name
        if (item.isDirectory()) {
          entries.push({ path: itemPath, type: 'directory' })
          await walk(full, itemPath)
        } else if (item.isFile()) {
          const info = await lstat(full)
          if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1) continue
          entries.push({ path: itemPath, type: 'file', bytes: info.size })
        }
      }
    }
    await walk(target, relativePath)
    return { directory: canonicalRoot, entries }
  }

  async read(
    sessionId: string,
    relativePath: string,
  ): Promise<{ path: string; absolutePath: string; content: string; bytes: number }> {
    const { path, absolutePath, bytes } = await this.readBytes(sessionId, relativePath)
    if (!isUtf8(bytes) || bytes.includes(0))
      throw new ToolFailure(
        `Session file "${path}" is binary and cannot be read as UTF-8 text.`,
        'SESSION_FILE_BINARY',
      )
    return { path, absolutePath, content: bytes.toString('utf8'), bytes: bytes.length }
  }

  async readBytes(
    sessionId: string,
    relativePath: string,
  ): Promise<{ path: string; absolutePath: string; bytes: Buffer }> {
    const { target, relativePath: normalized } = await this.resolveConfined(
      sessionId,
      relativePath,
      false,
    )
    let info
    try {
      info = await lstat(target)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT'))
        throw new ToolFailure(
          `Session file "${normalized}" does not exist.`,
          'SESSION_FILE_NOT_FOUND',
        )
      throw error
    }
    if (info.isSymbolicLink())
      throw new ToolFailure(
        'Symbolic links are not allowed in session storage.',
        'SESSION_FILE_SYMLINK',
      )
    if (!info.isFile())
      throw new ToolFailure(`Session path "${normalized}" is not a file.`, 'SESSION_FILE_NOT_FILE')
    if (info.nlink > 1)
      throw new ToolFailure(
        'Hard links are not allowed in session storage.',
        'SESSION_FILE_HARDLINK',
      )
    if (info.size > this.limits.maxFileBytes)
      throw new ToolFailure(
        `Session file "${normalized}" exceeds the ${Math.floor(this.limits.maxFileBytes / (1024 * 1024))} MiB file limit.`,
        'SESSION_FILE_TOO_LARGE',
      )
    const flags =
      process.platform === 'win32'
        ? fsConstants.O_RDONLY
        : fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
    const handle = await open(target, flags)
    try {
      const fdInfo = await handle.stat()
      if (!fdInfo.isFile())
        throw new ToolFailure(
          `Session path "${normalized}" is not a regular file.`,
          'SESSION_FILE_NOT_FILE',
        )
      if (fdInfo.nlink > 1)
        throw new ToolFailure(
          'Hard links are not allowed in session storage.',
          'SESSION_FILE_HARDLINK',
        )
      if (fdInfo.size > this.limits.maxFileBytes)
        throw new ToolFailure(
          `Session file "${normalized}" exceeds the ${Math.floor(this.limits.maxFileBytes / (1024 * 1024))} MiB file limit.`,
          'SESSION_FILE_TOO_LARGE',
        )
      const buffer = Buffer.alloc(fdInfo.size + 1)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length !== fdInfo.size)
        throw new ToolFailure(
          `Session file "${normalized}" changed while reading. Try again.`,
          'SESSION_FILE_READ_CHANGED',
        )
      return { path: normalized, absolutePath: target, bytes: buffer.subarray(0, length) }
    } finally {
      await handle.close()
    }
  }

  write(
    sessionId: string,
    relativePath: string,
    content: string,
  ): Promise<{ path: string; absolutePath: string; bytes: number }> {
    return this.queue.run(sessionId, async () => {
      const bytes = Buffer.byteLength(content, 'utf8')
      if (bytes > this.limits.maxFileBytes)
        throw new ToolFailure(
          `File content exceeds the ${Math.floor(this.limits.maxFileBytes / (1024 * 1024))} MiB file limit.`,
          'SESSION_FILE_TOO_LARGE',
        )
      const {
        canonicalRoot,
        target,
        relativePath: normalized,
      } = await this.resolveConfined(sessionId, relativePath, false)
      try {
        const existing = await lstat(target)
        if (existing.isSymbolicLink())
          throw new ToolFailure(
            'Symbolic links are not allowed in session storage.',
            'SESSION_FILE_SYMLINK',
          )
        if (existing.isDirectory())
          throw new ToolFailure(
            `Session path "${normalized}" is a directory.`,
            'SESSION_FILE_NOT_FILE',
          )
        if (existing.nlink > 1)
          throw new ToolFailure(
            'Hard links are not allowed in session storage.',
            'SESSION_FILE_HARDLINK',
          )
      } catch (error) {
        if (!hasErrorCode(error, 'ENOENT')) throw error
      }
      const usage = await this.measureUsage(canonicalRoot, target)
      if (usage.files + 1 > this.limits.maxFiles)
        throw new ToolFailure(
          `This session reached its limit of ${this.limits.maxFiles} scratch files.`,
          'SESSION_FILE_QUOTA',
        )
      if (usage.bytes + bytes > this.limits.maxSessionBytes)
        throw new ToolFailure(
          `This session reached its ${Math.floor(this.limits.maxSessionBytes / (1024 * 1024))} MiB scratch storage quota.`,
          'SESSION_FILE_QUOTA',
        )
      const parent = resolve(target, '..')
      await mkdir(parent, { recursive: true, mode: 0o700 })
      const canonicalParent = await realpath(parent)
      if (!isWithin(canonicalRoot, canonicalParent))
        throw new ToolFailure(
          'Session file destination resolves outside session storage.',
          'SESSION_FILE_SYMLINK',
        )
      await atomicWrite(target, content)
      return { path: normalized, absolutePath: target, bytes }
    })
  }

  delete(sessionId: string, relativePath: string): Promise<{ path: string; deleted: boolean }> {
    return this.queue.run(sessionId, async () => {
      const { target, relativePath: normalized } = await this.resolveConfined(
        sessionId,
        relativePath,
        false,
      )
      let info
      try {
        info = await lstat(target)
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT')) return { path: normalized, deleted: false }
        throw error
      }
      if (info.isSymbolicLink())
        throw new ToolFailure(
          'Symbolic links are not allowed in session storage.',
          'SESSION_FILE_SYMLINK',
        )
      if (info.isFile() && info.nlink > 1)
        throw new ToolFailure(
          'Hard links are not allowed in session storage.',
          'SESSION_FILE_HARDLINK',
        )
      await rm(target, { recursive: info.isDirectory(), force: false })
      return { path: normalized, deleted: true }
    })
  }
}
