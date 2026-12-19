import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, open, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { isUtf8 } from 'node:buffer'
import { extname, isAbsolute, join, relative, resolve, dirname } from 'node:path'
import { promisify } from 'node:util'
import type {
  ChangeSummary,
  CodeState,
  FileChange,
  ProjectFile,
  FileView,
} from '../../shared/contracts'
import { gitArguments, gitEnvironment } from './git-safety'

const execute = promisify(execFile)
const OMIT_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'out', 'build'])
const MAX_PREVIEW_BYTES = 1024 * 1024

export function hasErrorCode(error: unknown, code: string | number): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export async function git(root: string, ...args: string[]): Promise<string> {
  return runGit(root, args)
}

export async function runGit(
  root: string,
  args: string[],
  options: {
    maxBuffer?: number
    env?: NodeJS.ProcessEnv
    input?: string
    signal?: AbortSignal
    safeArgs?: string[]
  } = {},
): Promise<string> {
  const safeArgs = options.safeArgs ?? (await gitArguments(root, options.signal))
  const request = execute('git', [...safeArgs, ...args], {
    cwd: root,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    timeout: 30_000,
    signal: options.signal,
    env: options.env ?? gitEnvironment(),
  })
  let inputError: Error | null = null
  if (options.input !== undefined) {
    const input = request.child.stdin
    if (!input) {
      await request
      throw new Error('Git input could not be opened.')
    }
    input.once('error', (error: Error) => {
      inputError = error
    })
    input.end(options.input)
  }
  const { stdout } = await request
  if (inputError) throw inputError
  return stdout
}

export function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path !== '..' && !/^\.\.[\\/]/.test(path) && !isAbsolute(path)
}

export class OutsideProjectError extends Error {}

export async function projectPath(root: string, path: string): Promise<string> {
  if (path.split(/[\\/]/).some((part) => part.toLowerCase() === '.git')) {
    throw new Error('Git metadata is not accessible through project tools.')
  }
  const canonicalRoot = await realpath(root)
  const candidate = resolve(canonicalRoot, path)
  if (!isWithin(canonicalRoot, candidate)) {
    throw new OutsideProjectError('The path is outside this project.')
  }
  let ancestor = candidate
  while (true) {
    try {
      const canonicalAncestor = await realpath(ancestor)
      if (!isWithin(canonicalRoot, canonicalAncestor)) {
        throw new OutsideProjectError(
          'The path resolves outside this project through a symbolic link.',
        )
      }
      return candidate
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
      const parent = dirname(ancestor)
      if (parent === ancestor) throw new Error('The project path cannot be resolved.')
      ancestor = parent
    }
  }
}

export function parseGitChanges(output: string): FileChange[] {
  const entries = output.split('\0').filter(Boolean)
  const changes: FileChange[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (!entry) continue
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    const renamed = code.includes('R') || code.includes('C')
    const previousPath = renamed ? (entries[++index] ?? null) : null
    const status =
      code === '??'
        ? '?'
        : code.includes('D')
          ? 'D'
          : renamed
            ? 'R'
            : code.includes('A')
              ? 'A'
              : 'M'
    changes.push({ path, previousPath, status })
  }
  return changes
}

async function nonGitFiles(root: string, directory = ''): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isDirectory() && !OMIT_DIRECTORIES.has(entry.name)) {
      result.push(...(await nonGitFiles(root, path)))
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      result.push(path)
    }
  }
  return result
}

export function parseGitNumstat(output: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  const entries = output.split('\0')
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (!entry) continue
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(entry)
    if (!match) continue
    const [, added, deleted, path] = match
    if (added !== '-') additions += Number(added)
    if (deleted !== '-') deletions += Number(deleted)
    // In `git diff --numstat -z`, renames/copies have an empty path after the second tab
    // followed by two NUL-separated paths: <old>\0<new>\0.
    if (path === '') index += 2
  }
  return { additions, deletions }
}

export function countTextLines(bytes: Buffer): number {
  if (!bytes.length || bytes.includes(0) || !isUtf8(bytes)) return 0
  let lines = 0
  for (const byte of bytes) if (byte === 0x0a) lines += 1
  if (bytes[bytes.length - 1] !== 0x0a) lines += 1
  return lines
}

export interface ProjectInspection {
  branch: string | null
  codeState: CodeState
  files: ProjectFile[]
  changes: FileChange[]
  changeSummary?: ChangeSummary
  scripts: Record<string, string>
}

export async function inspectProject(root: string): Promise<ProjectInspection> {
  if (!(await stat(root)).isDirectory()) throw new Error('Select a project directory.')
  let repository = false
  try {
    repository = (await git(root, 'rev-parse', '--is-inside-work-tree')).trim() === 'true'
  } catch (error) {
    if (!hasErrorCode(error, 128) && !hasErrorCode(error, 'ENOENT')) throw error
  }
  let head: string | null = null
  let branch: string | null = null
  let paths: string[]
  let changes: FileChange[] = []
  let additions = 0
  let deletions = 0
  const untrackedPaths = new Set<string>()
  if (repository) {
    paths = (await git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'))
      .split('\0')
      .filter(Boolean)
    branch = (await git(root, 'branch', '--show-current')).trim() || 'Detached HEAD'
    changes = parseGitChanges(
      await git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'),
    )
    try {
      head = (await git(root, 'rev-parse', '--verify', 'HEAD')).trim()
    } catch (error) {
      if (!hasErrorCode(error, 128)) throw error
    }
    if (changes.length > 0) {
      for (const change of changes) if (change.status === '?') untrackedPaths.add(change.path)
      const numstat = await git(
        root,
        ...(head ? ['diff', '--numstat', '-z', head] : ['diff', '--cached', '--numstat', '-z']),
      )
      const totals = parseGitNumstat(numstat)
      additions += totals.additions
      deletions += totals.deletions
    }
  } else {
    paths = await nonGitFiles(root)
  }
  paths = [...new Set(paths)].sort()

  const hash = createHash('sha256')
  const files: ProjectFile[] = []
  for (const path of paths) {
    const absolute = resolve(root, path)
    if (!isWithin(root, absolute)) throw new Error(`Invalid project file: ${path}`)
    let info
    try {
      info = await lstat(absolute)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) continue
      throw error
    }
    if (!info.isFile() && !info.isSymbolicLink()) continue
    const content = info.isSymbolicLink()
      ? Buffer.from(await readlink(absolute))
      : await readFile(absolute)
    if (!info.isSymbolicLink() && untrackedPaths.has(path)) {
      additions += countTextLines(content)
    }
    hash.update(JSON.stringify([path, info.mode & 0o777, info.isSymbolicLink()]))
    hash.update(createHash('sha256').update(content).digest())
    files.push({ path, size: info.size })
  }
  let scripts: Record<string, string> = {}
  const packagePath = files.find((file) => file.path === 'package.json')
  if (packagePath) {
    const parsed: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && 'scripts' in parsed) {
      const value = parsed.scripts
      if (typeof value === 'object' && value !== null) {
        scripts = Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      }
    }
  }
  return {
    branch,
    files,
    changes,
    ...(repository ? { changeSummary: { files: changes.length, additions, deletions } } : {}),
    scripts,
    codeState: {
      id: hash.digest('hex'),
      head,
      capturedAt: Date.now(),
      fileCount: files.length,
    },
  }
}

export async function readProjectBytes(
  root: string,
  path: string,
  maxBytes: number,
  tooLarge: string,
): Promise<Buffer> {
  const absolute = await projectPath(root, path)
  const handle = await open(absolute, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Select a file, not a directory.')
    if (info.size > maxBytes) throw new Error(tooLarge)
    const buffer = Buffer.alloc(maxBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxBytes) throw new Error(tooLarge)
    return buffer.subarray(0, length)
  } finally {
    await handle.close()
  }
}

export async function readProjectFile(root: string, path: string): Promise<FileView> {
  const content = await readProjectBytes(
    root,
    path,
    MAX_PREVIEW_BYTES,
    'File previews are limited to 1 MiB.',
  )
  if (content.includes(0)) throw new Error('Binary files cannot be previewed.')
  if (!isUtf8(content)) throw new Error('This file is not valid UTF-8 and cannot be previewed.')
  return { path, content: content.toString('utf8'), language: extname(path).slice(1) || 'text' }
}

export async function readProjectDiff(
  root: string,
  path: string,
  baseline = 'HEAD',
  changes?: readonly FileChange[],
): Promise<string> {
  await projectPath(root, path)
  const diff = await git(root, 'diff', '--no-ext-diff', '--no-textconv', baseline, '--', path)
  if (diff) return diff
  const knownChanges = changes ?? (await inspectProject(root)).changes
  if (knownChanges.some((change) => change.path === path && change.status === '?')) {
    const file = await readProjectFile(root, path)
    const lines = file.content.split('\n')
    return `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`
  }
  return ''
}
