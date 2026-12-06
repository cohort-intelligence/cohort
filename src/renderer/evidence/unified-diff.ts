export type DiffLineKind = 'metadata' | 'hunk' | 'context' | 'added' | 'removed' | 'marker' | 'raw'

export interface DiffLine {
  text: string
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
}

export interface DiffFile {
  oldPath: string | null
  newPath: string | null
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied'
  binary: boolean
  modeChanged: boolean
  additions: number
  deletions: number
  lines: DiffLine[]
  limitations: string[]
}

export interface UnifiedDiff {
  files: DiffFile[]
  rawLines: DiffLine[]
  additions: number
  deletions: number
  limitations: string[]
}

interface Hunk {
  oldNext: number
  newNext: number
  oldRemaining: number
  newRemaining: number
  lines: DiffLine[]
  invalid: boolean
}

function line(text: string, kind: DiffLineKind = 'metadata'): DiffLine {
  return { text, kind, oldLine: null, newLine: null }
}

function warn(file: DiffFile, message: string): void {
  if (!file.limitations.includes(message)) file.limitations.push(message)
}

function quotedEnd(value: string): number {
  for (let index = 1; index < value.length; index++) {
    if (value[index] === '\\') index++
    else if (value[index] === '"') return index + 1
  }
  return -1
}

// Git's C-style quoting encodes non-ASCII path bytes as octal UTF-8, not JSON escapes.
function decodePath(value: string): string | null {
  if (!value.startsWith('"')) return value || null
  if (quotedEnd(value) !== value.length) return null
  const escapes: Record<string, string> = {
    a: '\x07',
    b: '\b',
    t: '\t',
    n: '\n',
    v: '\v',
    f: '\f',
    r: '\r',
    '"': '"',
    '\\': '\\',
  }
  let result = ''
  for (let index = 1; index < value.length - 1; index++) {
    if (value[index] !== '\\') {
      result += value[index]
      continue
    }
    const bytes: number[] = []
    while (value[index] === '\\' && /[0-7]/.test(value[index + 1] ?? '')) {
      const octal = value.slice(index + 1).match(/^[0-7]{1,3}/)![0]
      const byte = Number.parseInt(octal, 8)
      if (byte > 255) return null
      bytes.push(byte)
      index += octal.length + 1
    }
    if (bytes.length) {
      try {
        result += new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
      } catch {
        return null
      }
      index--
    } else {
      const escaped = escapes[value[++index] ?? '']
      if (escaped === undefined) return null
      result += escaped
    }
  }
  return result
}

function sourcePath(path: string): string | null {
  return path === '/dev/null' ? null : path.replace(/^[ab]\//, '')
}

function headerPaths(value: string): [string, string] | null {
  const candidates: [string, string][] = []
  for (let index = 1; index < value.length; index++) {
    if (value[index] !== ' ') continue
    const oldPath = decodePath(value.slice(0, index))
    const newPath = decodePath(value.slice(index + 1))
    if (oldPath?.startsWith('a/') && newPath?.startsWith('b/')) candidates.push([oldPath, newPath])
  }
  // Spaces do not cause Git to quote a path; identical paths disambiguate mode-only headers.
  return (
    candidates.find(([oldPath, newPath]) => oldPath.slice(2) === newPath.slice(2)) ??
    (candidates.length === 1 ? candidates[0]! : null)
  )
}

function markerPath(value: string): { path: string | null; valid: boolean } {
  const field = value.startsWith('"')
    ? value.slice(0, quotedEnd(value) > 0 ? quotedEnd(value) : value.length)
    : value.split('\t')[0]!
  const path = decodePath(field)
  return { path: path === null ? null : sourcePath(path), valid: path !== null }
}

function newFile(): DiffFile {
  return {
    oldPath: null,
    newPath: null,
    status: 'modified',
    binary: false,
    modeChanged: false,
    additions: 0,
    deletions: 0,
    lines: [],
    limitations: [],
  }
}

function hunkHeader(text: string): Hunk | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(text)
  if (!match) return null
  const [oldNext, oldRemaining, newNext, newRemaining] = [
    Number(match[1]),
    Number(match[2] ?? 1),
    Number(match[3]),
    Number(match[4] ?? 1),
  ]
  if (
    ![oldNext, oldRemaining, newNext, newRemaining].every(Number.isSafeInteger) ||
    (oldRemaining! > 0 && oldRemaining! - 1 > Number.MAX_SAFE_INTEGER - oldNext!) ||
    (newRemaining! > 0 && newRemaining! - 1 > Number.MAX_SAFE_INTEGER - newNext!) ||
    (oldRemaining! > 0 && oldNext === 0) ||
    (newRemaining! > 0 && newNext === 0)
  )
    return null
  return {
    oldNext: oldNext!,
    oldRemaining: oldRemaining!,
    newNext: newNext!,
    newRemaining: newRemaining!,
    lines: [],
    invalid: false,
  }
}

export function parseUnifiedDiff(text: string): UnifiedDiff {
  const result: UnifiedDiff = {
    files: [],
    rawLines: [],
    additions: 0,
    deletions: 0,
    limitations: [],
  }
  if (!text.trim()) return result
  const source = text.split('\n')
  if (source.at(-1) === '') source.pop()
  let file: DiffFile | null = null
  let hunk: Hunk | null = null

  const finishHunk = (): void => {
    if (file && hunk) {
      if (hunk.invalid) {
        for (const row of hunk.lines) row.oldLine = row.newLine = null
        warn(file, 'Malformed hunk; source positions are unavailable for that hunk.')
      } else if (hunk.oldRemaining || hunk.newRemaining) {
        warn(file, 'Incomplete hunk; only visible lines are counted and positioned.')
      }
    }
    hunk = null
  }

  for (let index = 0; index < source.length; index++) {
    const raw = source[index]!
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const markerPair =
      text.startsWith('--- ') &&
      source[index + 1]?.startsWith('+++ ') &&
      (!hunk || (!hunk.oldRemaining && !hunk.newRemaining))

    if (
      text.startsWith('diff --git ') ||
      (markerPair && (!file || file.lines.some((row) => row.kind === 'hunk')))
    ) {
      finishHunk()
      file = newFile()
      result.files.push(file)
      if (text.startsWith('diff --git ')) {
        const paths = headerPaths(text.slice(11))
        if (paths) {
          file.oldPath = sourcePath(paths[0])
          file.newPath = sourcePath(paths[1])
        }
        file.lines.push(line(raw))
        continue
      }
    }
    if (!file) {
      result.rawLines.push(
        line(
          raw,
          text.startsWith('+') && !text.startsWith('+++ ')
            ? 'added'
            : text.startsWith('-') && !text.startsWith('--- ')
              ? 'removed'
              : 'raw',
        ),
      )
      continue
    }

    if (text.startsWith('@@')) {
      finishHunk()
      hunk = hunkHeader(text)
      file.lines.push(line(raw, hunk ? 'hunk' : 'raw'))
      if (!hunk)
        warn(file, 'Unsupported or malformed hunk header; source positions are unavailable.')
      continue
    }
    if (text === '\\ No newline at end of file') {
      file.lines.push(line(raw, 'marker'))
      continue
    }
    if (hunk && !hunk.oldRemaining && !hunk.newRemaining && text === '') finishHunk()
    if (markerPair) {
      finishHunk()
      const oldPath = markerPath(text.slice(4))
      const newPath = markerPath(source[index + 1]!.replace(/\r$/, '').slice(4))
      if (oldPath.valid) file.oldPath = oldPath.path
      if (newPath.valid) file.newPath = newPath.path
      if (!oldPath.valid || !newPath.valid) warn(file, 'Some file paths could not be decoded.')
      if (oldPath.valid && oldPath.path === null) file.status = 'added'
      if (newPath.valid && newPath.path === null) file.status = 'deleted'
      file.lines.push(line(raw), line(source[++index]!))
      continue
    }
    if (hunk) {
      const kind = text.startsWith('+')
        ? 'added'
        : text.startsWith('-')
          ? 'removed'
          : text.startsWith(' ')
            ? 'context'
            : 'raw'
      const row = line(raw, kind)
      if (kind === 'raw') {
        hunk.invalid = true
      } else {
        const usesOld = kind !== 'added'
        const usesNew = kind !== 'removed'
        if ((usesOld && hunk.oldRemaining <= 0) || (usesNew && hunk.newRemaining <= 0))
          hunk.invalid = true
        if (!hunk.invalid) {
          if (usesOld) row.oldLine = hunk.oldNext++
          if (usesNew) row.newLine = hunk.newNext++
        }
        if (usesOld) hunk.oldRemaining--
        if (usesNew) hunk.newRemaining--
        if (kind === 'added') file.additions++
        if (kind === 'removed') file.deletions++
      }
      hunk.lines.push(row)
      file.lines.push(row)
      continue
    }

    let metadata = true
    if (text.startsWith('new file mode ')) {
      file.status = 'added'
      file.oldPath = null
    } else if (text.startsWith('deleted file mode ')) {
      file.status = 'deleted'
      file.newPath = null
    } else if (/^(old|new) mode /.test(text)) file.modeChanged = true
    else if (/^(rename|copy) (from|to) /.test(text)) {
      const match = /^(rename|copy) (from|to) (.*)$/.exec(text)!
      file.status = match[1] === 'rename' ? 'renamed' : 'copied'
      const path = decodePath(match[3]!)
      if (path === null) warn(file, 'Some file paths could not be decoded.')
      else if (match[2] === 'from') file.oldPath = path
      else file.newPath = path
    } else if (text === 'GIT binary patch' || /^Binary files .* differ$/.test(text)) {
      file.binary = true
    } else if (
      !file.binary &&
      !/^(index |similarity index |dissimilarity index |--- |\+\+\+ |$)/.test(text)
    ) {
      metadata = false
      warn(file, 'Unparsed text is retained; source positions and counts may be incomplete.')
    }
    const rawKind = text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : 'raw'
    file.lines.push(line(raw, metadata ? 'metadata' : rawKind))
  }
  finishHunk()
  for (const file of result.files) {
    if (!file.oldPath && !file.newPath)
      warn(file, 'File path unavailable; original metadata is retained.')
    result.additions += file.additions
    result.deletions += file.deletions
  }
  if (result.rawLines.length)
    result.limitations.push(
      'Unstructured diff text is retained. Source positions and change counts are unavailable for that text.',
    )
  if (result.files.some((file) => file.limitations.length))
    result.limitations.push(
      'Some file sections could not be fully parsed. Counts describe visible hunk lines only.',
    )
  return result
}

export function diffFilePath(file: DiffFile, index: number): string {
  return file.newPath ?? file.oldPath ?? `Unknown file ${index + 1}`
}

export function diffFileStatus(file: DiffFile): string {
  return [file.status, file.binary ? 'binary' : '', file.modeChanged ? 'mode change' : '']
    .filter(Boolean)
    .join(' / ')
}
