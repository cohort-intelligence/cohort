import { lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  countTextLines,
  inspectProject,
  parseGitNumstat,
  readProjectDiff,
} from '../../../src/main/projects/project-files'
import { makeRepository } from '../../support/project'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    readFile: vi.fn(actual.readFile),
    readdir: vi.fn(actual.readdir),
  }
})

const directories: string[] = []
afterEach(async () => {
  vi.resetAllMocks()
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function mockProjectFiles(count: number, size?: number) {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cohort-project-files-')))
  directories.push(root)
  const template = join(root, 'template.txt')
  const content = Buffer.from('project content')
  await writeFile(template, content)
  const entry = (await actual.readdir(root, { withFileTypes: true }))[0]!
  const info = await actual.lstat(template)
  if (size !== undefined) info.size = size
  const paths = Array.from({ length: count }, (_, index) => `file-${index}.txt`)
  const absolutePaths = new Set(paths.map((path) => join(root, path)))
  const readDirectory: (
    path: string,
    options: { withFileTypes: true },
  ) => Promise<Array<typeof entry>> = readdir
  vi.mocked(readDirectory).mockResolvedValue(
    paths.map((name) => Object.assign(Object.create(entry), { name }) as typeof entry),
  )
  vi.mocked(lstat).mockImplementation((path, options) =>
    absolutePaths.has(path.toString()) ? Promise.resolve(info) : actual.lstat(path, options),
  )
  vi.mocked(readFile).mockImplementation((path, options) =>
    absolutePaths.has(path.toString()) ? Promise.resolve(content) : actual.readFile(path, options),
  )
  return { root, paths, size: info.size }
}

describe('project Code States', () => {
  it('reuses known changes for untracked diffs without hashing unrelated files again', async () => {
    const root = await makeRepository()
    await writeFile(join(root, 'new.ts'), 'export const added = true\n')
    const before = await inspectProject(root)
    vi.mocked(readFile).mockClear()
    expect(await readProjectDiff(root, 'new.ts', 'HEAD', before.changes)).toContain(
      '+export const added = true',
    )
    expect(vi.mocked(readFile).mock.calls.some(([path]) => path === join(root, 'feature.ts'))).toBe(
      false,
    )
  })

  it('detects changed contents even when Git HEAD has not changed', async () => {
    const root = await makeRepository()
    const before = await inspectProject(root)
    expect(before.changeSummary).toEqual({ files: 0, additions: 0, deletions: 0 })
    await writeFile(join(root, 'feature.ts'), 'export const status = "closed"\n')
    const after = await inspectProject(root)
    expect(after.codeState.head).toBe(before.codeState.head)
    expect(after.codeState.id).not.toBe(before.codeState.id)
    expect(after.changes).toEqual([{ path: 'feature.ts', previousPath: null, status: 'M' }])
    expect(after.changeSummary).toEqual({ files: 1, additions: 1, deletions: 1 })
  })

  it('summarizes tracked and untracked line additions/deletions and ignores binary files', async () => {
    expect(
      parseGitNumstat(
        ['4\t2\tsrc/a.ts', '-\t-\tlogo.png', '3\t1\t', 'old.ts', 'new.ts', ''].join('\0'),
      ),
    ).toEqual({ additions: 7, deletions: 3 })
    expect(countTextLines(Buffer.from('one\ntwo\n'))).toBe(2)
    expect(countTextLines(Buffer.from('one\ntwo'))).toBe(2)
    expect(countTextLines(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]))).toBe(0)

    const root = await makeRepository()
    await writeFile(join(root, 'feature.ts'), 'line 1\nline 2\nline 3\n')
    await writeFile(join(root, 'added.ts'), 'export const a = 1\nexport const b = 2\n')
    await writeFile(join(root, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x0a]))
    const inspection = await inspectProject(root)
    expect(inspection.changeSummary).toEqual({
      files: 3,
      additions: 5,
      deletions: 1,
    })
  })

  it('inspects more than 10,000 files in a non-Git project', async () => {
    const { root, paths } = await mockProjectFiles(10_001)
    const inspection = await inspectProject(root)
    expect(inspection.files.map((file) => file.path)).toEqual([...paths].sort())
    expect(inspection.codeState).toMatchObject({ head: null, fileCount: 10_001 })
  })

  it('inspects more than 128 MiB of total project content', async () => {
    const { root, paths, size } = await mockProjectFiles(2, 65 * 1024 * 1024)
    const inspection = await inspectProject(root)
    expect(inspection.files).toEqual(paths.map((path) => ({ path, size })))
    expect(inspection.codeState).toMatchObject({ head: null, fileCount: 2 })
  })
})
