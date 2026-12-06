import { describe, expect, it } from 'vitest'
import {
  diffFilePath,
  diffFileStatus,
  parseUnifiedDiff,
} from '../../../src/renderer/evidence/unified-diff'

const multipleFiles = [
  'diff --git a/src/first.ts b/src/first.ts',
  'index 111..222 100644',
  '--- a/src/first.ts',
  '+++ b/src/first.ts',
  '@@ -1,3 +1,3 @@',
  ' context',
  '-before',
  '+after',
  ' end',
  '@@ -100,3 +200,3 @@ named section',
  ' shared',
  '-old',
  '+new',
  ' last',
  'diff --git a/src/second.ts b/src/second.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/second.ts',
  '@@ -0,0 +1,2 @@',
  '+one',
  '+two',
  '\\ No newline at end of file',
  '',
].join('\n')

describe('unified diff source positions', () => {
  it('navigates multiple files and restarts real positions at each hunk', () => {
    const parsed = parseUnifiedDiff(multipleFiles)
    expect(parsed.files.map(diffFilePath)).toEqual(['src/first.ts', 'src/second.ts'])
    expect(parsed).toMatchObject({ additions: 4, deletions: 2, limitations: [] })
    const first = parsed.files[0]!
    expect(first.lines.filter((line) => line.oldLine !== null || line.newLine !== null)).toEqual([
      { text: ' context', kind: 'context', oldLine: 1, newLine: 1 },
      { text: '-before', kind: 'removed', oldLine: 2, newLine: null },
      { text: '+after', kind: 'added', oldLine: null, newLine: 2 },
      { text: ' end', kind: 'context', oldLine: 3, newLine: 3 },
      { text: ' shared', kind: 'context', oldLine: 100, newLine: 200 },
      { text: '-old', kind: 'removed', oldLine: 101, newLine: null },
      { text: '+new', kind: 'added', oldLine: null, newLine: 201 },
      { text: ' last', kind: 'context', oldLine: 102, newLine: 202 },
    ])
    expect(parsed.files[1]).toMatchObject({
      status: 'added',
      oldPath: null,
      newPath: 'src/second.ts',
      additions: 2,
    })
    expect(parsed.files[1]!.lines.at(-1)).toEqual({
      text: '\\ No newline at end of file',
      kind: 'marker',
      oldLine: null,
      newLine: null,
    })
  })

  it('handles omitted counts and zero-count deletion without inventing line zero', () => {
    const parsed = parseUnifiedDiff(
      ['--- a/gone.ts', '+++ /dev/null', '@@ -7 +6,0 @@', '-gone'].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({
      status: 'deleted',
      oldPath: 'gone.ts',
      newPath: null,
      additions: 0,
      deletions: 1,
      limitations: [],
    })
    expect(parsed.files[0]!.lines.at(-1)).toMatchObject({ oldLine: 7, newLine: null })
  })

  it('handles an insertion after an existing line and an empty zero-count hunk', () => {
    const parsed = parseUnifiedDiff(
      ['--- a/file', '+++ b/file', '@@ -20,0 +21,1 @@', '+inserted', '@@ -40,0 +41,0 @@'].join(
        '\n',
      ),
    )
    expect(parsed.files[0]!.lines.find((row) => row.kind === 'added')).toMatchObject({
      oldLine: null,
      newLine: 21,
    })
    expect(parsed.files[0]!.limitations).toEqual([])
  })

  it('never counts ---/+++ file metadata as changed source lines', () => {
    const parsed = parseUnifiedDiff('--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new')
    expect(parsed.files[0]!.lines.slice(0, 2).map((row) => row.kind)).toEqual([
      'metadata',
      'metadata',
    ])
    expect(parsed).toMatchObject({ additions: 1, deletions: 1 })
  })

  it('still recognizes removed/added content starting with --/++ inside a hunk', () => {
    const parsed = parseUnifiedDiff(
      '--- a/file\n+++ b/file\n@@ -1 +1 @@\n--- source content\n+++ source content',
    )
    expect(parsed.files[0]!.lines.slice(-2)).toEqual([
      { text: '--- source content', kind: 'removed', oldLine: 1, newLine: null },
      { text: '+++ source content', kind: 'added', oldLine: null, newLine: 1 },
    ])
    expect(parsed.files).toHaveLength(1)
  })

  it('keeps CRLF input text while deriving source positions', () => {
    const parsed = parseUnifiedDiff('--- a/file\r\n+++ b/file\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n')
    expect(parsed.files[0]!.lines.at(-1)).toMatchObject({ text: '+new\r', newLine: 1 })
    expect(parsed.files[0]!.limitations).toEqual([])
  })

  it('retains blank separators after complete hunks without invalidating source positions', () => {
    const parsed = parseUnifiedDiff('--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n\n\n')
    expect(parsed.files[0]!.lines.find((row) => row.text === '+new')).toMatchObject({
      newLine: 1,
    })
    expect(parsed.files[0]!.lines.at(-1)?.text).toBe('')
    expect(parsed.files[0]!.limitations).toEqual([])
  })
})

describe('Git paths and metadata', () => {
  it('decodes unquoted paths with spaces including mode-only headers', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/folder b/name with spaces.ts b/folder b/name with spaces.ts\nold mode 100644\nnew mode 100755',
    )
    expect(parsed.files[0]).toMatchObject({
      oldPath: 'folder b/name with spaces.ts',
      newPath: 'folder b/name with spaces.ts',
      modeChanged: true,
      additions: 0,
      deletions: 0,
      limitations: [],
    })
    expect(diffFileStatus(parsed.files[0]!)).toBe('modified / mode change')
  })

  it('decodes Git octal UTF-8 paths in headers and source markers', () => {
    const path = String.raw`src/\344\270\255\346\226\207.ts`
    const parsed = parseUnifiedDiff(
      [
        `diff --git "a/${path}" "b/${path}"`,
        `--- "a/${path}"`,
        `+++ "b/${path}"`,
        '@@ -1 +1 @@',
        '-old',
        '+new',
      ].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({
      oldPath: 'src/中文.ts',
      newPath: 'src/中文.ts',
      limitations: [],
    })
  })

  it('handles mixed quoted/unquoted headers and escaped tabs, quotes and backslashes', () => {
    const parsed = parseUnifiedDiff(
      [
        String.raw`diff --git a/old file.ts "b/new\t\"\\file.ts"`,
        'similarity index 100%',
        'rename from old file.ts',
        String.raw`rename to "new\t\"\\file.ts"`,
      ].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({
      status: 'renamed',
      oldPath: 'old file.ts',
      newPath: 'new\t"\\file.ts',
      limitations: [],
    })
  })

  it('does not strip a/ or b/ from actual rename/copy metadata paths', () => {
    const parsed = parseUnifiedDiff(
      [
        'diff --git a/a/old.ts b/b/new.ts',
        'similarity index 100%',
        'copy from a/old.ts',
        'copy to b/new.ts',
      ].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({
      status: 'copied',
      oldPath: 'a/old.ts',
      newPath: 'b/new.ts',
    })
    expect(diffFileStatus(parsed.files[0]!)).toBe('copied')
  })

  it('handles bare unified paths with tab-separated timestamps', () => {
    const parsed = parseUnifiedDiff(
      '--- a/file with spaces\t2026-10-08\n+++ b/file with spaces\t2026-10-08\n@@ -1 +1 @@\n-old\n+new',
    )
    expect(parsed.files[0]).toMatchObject({
      oldPath: 'file with spaces',
      newPath: 'file with spaces',
      limitations: [],
    })
  })

  it('supports multiple bare unified files', () => {
    const parsed = parseUnifiedDiff(
      '--- a/one\n+++ b/one\n@@ -1 +1 @@\n-a\n+b\n--- a/two\n+++ b/two\n@@ -1 +1 @@\n-c\n+d',
    )
    expect(parsed.files.map(diffFilePath)).toEqual(['one', 'two'])
    expect(parsed).toMatchObject({ additions: 2, deletions: 2, limitations: [] })
  })

  it('describes binary changes while preserving every binary patch line', () => {
    const text =
      'diff --git a/picture.png b/picture.png\nindex aaa..bbb 100644\nGIT binary patch\nliteral 4\n+not a source addition\n\nliteral 3\n-Not a source removal'
    const parsed = parseUnifiedDiff(text)
    expect(parsed.files[0]).toMatchObject({
      binary: true,
      additions: 0,
      deletions: 0,
      limitations: [],
    })
    expect(parsed.files[0]!.lines.map((line) => line.text).join('\n')).toBe(text)
    expect(
      parsed.files[0]!.lines.every((line) => line.oldLine === null && line.newLine === null),
    ).toBe(true)
  })

  it('handles binary added/deleted file metadata and binary-file notices', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/new.bin b/new.bin\nnew file mode 100644\nBinary files /dev/null and b/new.bin differ\ndiff --git a/gone.bin b/gone.bin\ndeleted file mode 100644\nBinary files a/gone.bin and /dev/null differ',
    )
    expect(parsed.files.map((file) => [file.status, file.binary])).toEqual([
      ['added', true],
      ['deleted', true],
    ])
    expect(parsed.additions).toBe(0)
    expect(parsed.files[0]!.oldPath).toBeNull()
    expect(parsed.files[1]!.newPath).toBeNull()
  })

  it('handles a rename with content changes and a mode change together', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/old name.ts b/new name.ts\nold mode 100644\nnew mode 100755\nsimilarity index 90%\nrename from old name.ts\nrename to new name.ts\n--- a/old name.ts\n+++ b/new name.ts\n@@ -1 +1 @@\n-a\n+b',
    )
    expect(parsed.files[0]).toMatchObject({
      status: 'renamed',
      modeChanged: true,
      additions: 1,
      deletions: 1,
      limitations: [],
    })
    expect(diffFileStatus(parsed.files[0]!)).toBe('renamed / mode change')
  })
})

describe('empty, malformed and partial diffs', () => {
  it.each(['', '\n', ' \r\n'])('handles an empty diff without invented files', (text) => {
    expect(parseUnifiedDiff(text)).toEqual({
      files: [],
      rawLines: [],
      additions: 0,
      deletions: 0,
      limitations: [],
    })
  })

  it('retains synthetic/raw text with useful change classes but unavailable positions/counts', () => {
    const parsed = parseUnifiedDiff('+Synthetic fixture diff\n-Synthetic removed line')
    expect(parsed.files).toEqual([])
    expect(parsed.rawLines).toEqual([
      { text: '+Synthetic fixture diff', kind: 'added', oldLine: null, newLine: null },
      { text: '-Synthetic removed line', kind: 'removed', oldLine: null, newLine: null },
    ])
    expect(parsed).toMatchObject({ additions: 0, deletions: 0 })
    expect(parsed.limitations[0]).toContain('unavailable')
  })

  it('preserves preamble and unsupported combined diff text', () => {
    const text = 'diff --cc file.ts\nindex aaa,bbb..ccc\n@@@ -1,1 -1,1 +1,1 @@@\n++merged'
    const parsed = parseUnifiedDiff(text)
    expect(parsed.rawLines.map((line) => line.text).join('\n')).toBe(text)
    expect(parsed.rawLines.every((line) => line.oldLine === null && line.newLine === null)).toBe(
      true,
    )
    expect(parsed.limitations).not.toEqual([])
  })

  it('retains truncated hunks with positions only for the visible prefix', () => {
    const parsed = parseUnifiedDiff('--- a/file\n+++ b/file\n@@ -100,3 +200,3 @@\n shared\n-old')
    expect(parsed.files[0]!.lines.slice(-2).map((line) => [line.oldLine, line.newLine])).toEqual([
      [100, 200],
      [101, null],
    ])
    expect(parsed.files[0]!.limitations).toEqual([
      'Incomplete hunk; only visible lines are counted and positioned.',
    ])
    expect(parsed.limitations[0]).toContain('visible hunk lines')
  })

  it('does not infer positions when a hunk overruns its declared source range', () => {
    const parsed = parseUnifiedDiff('--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n+extra')
    expect(
      parsed.files[0]!.lines.every((line) => line.oldLine === null && line.newLine === null),
    ).toBe(true)
    expect(parsed.files[0]!.limitations[0]).toContain('Malformed hunk')
  })

  it('isolates malformed hunk positions from a following valid hunk', () => {
    const parsed = parseUnifiedDiff(
      '--- a/file\n+++ b/file\n@@ -1 +1 @@\n unexpected\nbad row\n@@ -100 +200 @@\n-old\n+new',
    )
    expect(parsed.files[0]!.lines.find((line) => line.text === ' unexpected')).toMatchObject({
      oldLine: null,
      newLine: null,
    })
    expect(parsed.files[0]!.lines.at(-1)).toMatchObject({ newLine: 200 })
    expect(parsed.files[0]!.limitations[0]).toContain('Malformed hunk')
  })

  it.each([
    '@@ missing @@',
    '@@ -0,1 +1,1 @@',
    '@@ -9007199254740992 +1 @@',
    '@@ -9007199254740991,2 +1,2 @@',
    '@@@ -1 +1 @@@',
  ])('retains malformed/unsupported hunk %s without source positions', (header) => {
    const parsed = parseUnifiedDiff(`--- a/file\n+++ b/file\n${header}\n-old\n+new`)
    expect(
      parsed.files[0]!.lines.every((line) => line.oldLine === null && line.newLine === null),
    ).toBe(true)
    expect(parsed.files[0]!.lines.map((line) => line.text)).toContain(header)
    expect(parsed.files[0]!.limitations[0]).toContain('malformed hunk header')
  })

  it.each([String.raw`"a/\377.ts"`, '"a/unterminated', String.raw`"a/\q.ts"`])(
    'retains undecodable path %s with an explicit limitation',
    (path) => {
      const parsed = parseUnifiedDiff(`diff --git ${path} ${path}\n--- ${path}\n+++ ${path}`)
      expect(diffFilePath(parsed.files[0]!, 0)).toBe('Unknown file 1')
      expect(parsed.files[0]!.lines.map((line) => line.text).join('\n')).toContain(path)
      expect(parsed.files[0]!.limitations).toContain('Some file paths could not be decoded.')
    },
  )

  it('retains complete text across raw preambles, valid files and malformed rows', () => {
    const text = `Patch preamble\n${multipleFiles}unexpected tail`
    const parsed = parseUnifiedDiff(text)
    expect(
      [...parsed.rawLines, ...parsed.files.flatMap((file) => file.lines)]
        .map((line) => line.text)
        .join('\n'),
    ).toBe(text)
    expect(parsed.limitations).not.toEqual([])
  })
})
