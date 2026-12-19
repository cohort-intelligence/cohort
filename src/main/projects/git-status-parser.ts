import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import {
  GIT_DIFF_LIMITS,
  type GitChange,
  type GitReadySnapshot,
  type GitSelection,
} from '../../shared/git-diffs'
import type { WorkbenchContext } from '../../shared/workbench'
import { isWithin } from './project-files'

export interface GitStatusEntry {
  change: GitChange
  fingerprint: string
  statusPaths: string[]
}

interface ParsedGitStatus {
  snapshot: GitReadySnapshot
  entries: Map<string, GitStatusEntry>
}

export function gitStatusEntryKey(group: GitSelection['group'], path: string): string {
  return `${group}\0${path}`
}

function assertPath(root: string, path: string): void {
  if (
    !path ||
    path.includes('\0') ||
    isAbsolute(path) ||
    !isWithin(root, resolve(root, path)) ||
    path.split(/[\\/]/).some((part) => part.toLowerCase() === '.git')
  )
    throw new Error('Choose a changed file inside the selected Git working directory.')
}

export function parseGitStatus(context: WorkbenchContext, output: string): ParsedGitStatus {
  let branch: string | null = null
  let head: string | null = null
  let upstream: GitReadySnapshot['upstream']
  const staged: GitChange[] = []
  const changes: GitChange[] = []
  const stagedFingerprint: string[] = []
  const entries = new Map<string, GitStatusEntry>()
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    if (record.startsWith('# branch.oid ')) {
      const value = record.slice(13)
      head = value === '(initial)' ? null : value
      continue
    }
    if (record.startsWith('# branch.head ')) {
      const value = record.slice(14)
      branch = value === '(detached)' ? null : value
      continue
    }
    if (record.startsWith('# branch.upstream ')) {
      upstream = { name: record.slice(18), ahead: null, behind: null }
      continue
    }
    if (upstream && record.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
      const ahead = Number(counts?.[1])
      const behind = Number(counts?.[2])
      if (Number.isSafeInteger(ahead) && Number.isSafeInteger(behind))
        upstream = { name: upstream.name, ahead, behind }
      continue
    }
    if (record.startsWith('# ')) continue
    if (record.startsWith('? ')) {
      const path = record.slice(2)
      assertPath(context.directory, path)
      const change: GitChange = { path, previousPath: null, status: '?', conflicted: false }
      changes.push(change)
      entries.set(gitStatusEntryKey('changes', path), {
        change,
        fingerprint: record,
        statusPaths: [path],
      })
      continue
    }
    const fields = record.split(' ')
    const type = fields[0]
    const code = fields[1]
    const offset = type === '1' ? 8 : type === '2' ? 9 : type === 'u' ? 10 : 0
    if (!offset || !code || !/^[.MADRCUT]{2}$/.test(code) || fields.length <= offset)
      throw new Error('Git returned an unsupported status entry. Refresh and try again.')
    const path = fields.slice(offset).join(' ')
    const previousPath = type === '2' ? records[++index] : null
    assertPath(context.directory, path)
    if (type === '2' && !previousPath) throw new Error('Git returned an incomplete rename entry.')
    if (previousPath) assertPath(context.directory, previousPath)
    const statusPaths = previousPath ? [path, previousPath] : [path]
    if (type === 'u') {
      stagedFingerprint.push(record)
      const change: GitChange = { path, previousPath: null, status: 'U', conflicted: true }
      changes.push(change)
      entries.set(gitStatusEntryKey('changes', path), {
        change,
        fingerprint: record,
        statusPaths,
      })
      continue
    }
    if (code[0] !== '.') {
      const origin = code[0] === 'R' || code[0] === 'C' ? (previousPath ?? null) : null
      const fingerprint = `${type}\t${code[0]}\t${fields[4] ?? ''}\t${fields[7] ?? ''}\t${path}\t${origin ?? ''}`
      stagedFingerprint.push(fingerprint)
      const change: GitChange = {
        path,
        previousPath: origin,
        status: code[0]!,
        conflicted: false,
      }
      staged.push(change)
      entries.set(gitStatusEntryKey('staged', path), {
        change,
        fingerprint,
        statusPaths,
      })
    }
    if (code[1] !== '.') {
      const origin = code[1] === 'R' || code[1] === 'C' ? (previousPath ?? null) : null
      const change: GitChange = {
        path,
        previousPath: origin,
        status: code[1]!,
        conflicted: false,
      }
      changes.push(change)
      entries.set(gitStatusEntryKey('changes', path), {
        change,
        fingerprint: `${code[1]}\t${fields[4] ?? ''}\t${fields[5] ?? ''}\t${fields[7] ?? ''}\t${path}\t${origin ?? ''}`,
        statusPaths,
      })
    }
  }
  if (staged.length > GIT_DIFF_LIMITS.files || changes.length > GIT_DIFF_LIMITS.files)
    throw new Error(
      'Git Diffs supports up to 5,000 files per group. Narrow the changes using Git in Terminal.',
    )
  const stagedRevision = createHash('sha256')
    .update(`${branch ?? ''}\0${head ?? ''}\0${stagedFingerprint.join('\0')}`)
    .digest('hex')
  return {
    snapshot: {
      ...context,
      state: 'ready',
      branch,
      head,
      ...(upstream ? { upstream } : {}),
      revision: createHash('sha256').update(output).digest('hex'),
      stagedRevision,
      staged,
      changes,
    },
    entries,
  }
}
