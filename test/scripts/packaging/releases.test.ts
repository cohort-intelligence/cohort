import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exists } from '../../../scripts/packaging/commands'
import {
  managedReleases,
  releaseName,
  removeRelease,
  withPackagingLock,
  type ReleaseMetadata,
} from '../../../scripts/packaging/releases'

let directory: string
let releases: string
const metadata: ReleaseMetadata = {
  version: '0.1.0',
  revision: '123456abcdef',
  dirty: false,
  builtAt: '2026-10-25T07:05:42.551Z',
  platform: 'darwin',
  arch: 'arm64',
}

async function release(values: Partial<ReleaseMetadata> = {}) {
  const manifest = { ...metadata, ...values }
  const directory = join(releases, releaseName(manifest))
  await mkdir(directory)
  await writeFile(join(directory, 'snapshot.json'), JSON.stringify(manifest))
  return { directory, metadata: manifest }
}

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'cohort-packaging-releases-')))
  releases = join(directory, 'releases')
  await mkdir(releases)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

describe('managed release cleanup', () => {
  it('names snapshots for Cohort and removes only the individually selected release', async () => {
    const old = await release()
    const windows = await release({ platform: 'win-x64', arch: 'x64' })
    const current = await release({ builtAt: '2026-10-25T08:05:42.000Z', dirty: true })
    expect(basename(windows.directory)).toBe('Cohort-0.1.0-win-x64-20261025T070542Z-123456abcdef')
    expect(basename(current.directory)).toBe(
      'Cohort-0.1.0-arm64-20261025T080542Z-123456abcdef-dirty',
    )
    const foreign = join(releases, basename(old.directory).replace(/^Cohort-/, 'Other-'))
    await mkdir(foreign)
    await writeFile(join(foreign, 'snapshot.json'), JSON.stringify(old.metadata))
    expect(await managedReleases(releases)).toHaveLength(3)
    expect(await managedReleases(releases)).toEqual(expect.arrayContaining([old, windows, current]))
    await expect(removeRelease(releases, { ...old, directory: foreign })).rejects.toThrow(
      'unmanaged release path',
    )
    await removeRelease(releases, old)
    expect(await exists(old.directory)).toBe(false)
    expect(await exists(windows.directory)).toBe(true)
    expect(await exists(current.directory)).toBe(true)
    expect(await exists(foreign)).toBe(true)
  })

  it('keeps unknown directories, incomplete builds, mismatched manifests and symlink targets', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const outside = join(directory, 'unrelated-data')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'keep')
    await mkdir(join(releases, 'Cohort-incomplete'))
    const wrong = await release()
    await writeFile(
      join(wrong.directory, 'snapshot.json'),
      JSON.stringify({ ...metadata, dirty: true }),
    )
    await symlink(outside, join(releases, 'Cohort-linked'), 'junction')
    expect(await managedReleases(releases)).toEqual([])
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
    expect(console.warn).toHaveBeenCalled()
  })

  it('refuses parent paths, symlinked release roots and changed metadata before deleting', async () => {
    const old = await release()
    await expect(removeRelease(releases, { ...old, directory })).rejects.toThrow(
      'unmanaged release path',
    )
    await writeFile(
      join(old.directory, 'snapshot.json'),
      JSON.stringify({ ...metadata, dirty: true }),
    )
    await expect(removeRelease(releases, old)).rejects.toThrow('metadata changed')
    const linked = join(directory, 'linked-releases')
    await symlink(releases, linked, 'junction')
    await expect(managedReleases(linked)).rejects.toThrow('symlinked release directory')
    expect(await exists(old.directory)).toBe(true)
  })
})

describe('packaging exclusivity', () => {
  it('rejects a symlinked release root before writing its lock', async () => {
    const linked = join(directory, 'linked-releases')
    await symlink(releases, linked, 'junction')
    const action = vi.fn()
    await expect(withPackagingLock(linked, action)).rejects.toThrow('symlinked release directory')
    expect(action).not.toHaveBeenCalled()
    expect(await exists(join(releases, 'packaging.lock'))).toBe(false)
  })

  it('prevents overlapping upgrades and releases the lock after a failure', async () => {
    await expect(
      withPackagingLock(releases, async () => {
        expect(await readFile(join(releases, 'packaging.lock'), 'utf8')).toBe(`${process.pid}\n`)
        await expect(withPackagingLock(releases, async () => {})).rejects.toThrow(
          'Another packaging run',
        )
        throw new Error('build failed')
      }),
    ).rejects.toThrow('build failed')
    expect(await exists(join(releases, 'packaging.lock'))).toBe(false)
    await expect(withPackagingLock(releases, async () => 'next build')).resolves.toBe('next build')
  })
})
