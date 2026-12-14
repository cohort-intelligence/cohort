import { lstat, open, readFile, readdir, realpath, rm, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { BRAND } from '../../src/shared/brand'
import { exists } from './commands'

const RELEASE_PREFIX = `${BRAND.displayName}-`

export const releaseMetadataSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/),
  revision: z.string().regex(/^[a-f0-9]{7,64}$/),
  dirty: z.boolean(),
  builtAt: z.iso.datetime(),
  platform: z.enum(['darwin', 'win-x64']),
  arch: z.enum(['arm64', 'x64']),
})
export type ReleaseMetadata = z.infer<typeof releaseMetadataSchema>
export type PackagePlatform = ReleaseMetadata['platform']
export type PackageArch = ReleaseMetadata['arch']
export interface Release {
  directory: string
  metadata: ReleaseMetadata
}

export function releaseName(metadata: ReleaseMetadata): string {
  const stamp = metadata.builtAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${RELEASE_PREFIX}${metadata.version}-${metadata.platform === 'darwin' ? metadata.arch : metadata.platform}-${stamp}-${metadata.revision}${metadata.dirty ? '-dirty' : ''}`
}

export function windowsInstallerName(version: string): string {
  return `${RELEASE_PREFIX}${version}-win-x64-Setup.exe`
}

export function packagedArtifactName(metadata: ReleaseMetadata): string {
  return metadata.platform === 'darwin'
    ? `${releaseName(metadata)}.zip`
    : windowsInstallerName(metadata.version)
}

async function assertReleaseRoot(releases: string): Promise<void> {
  if ((await realpath(releases)) !== resolve(releases))
    throw new Error(`Refusing a symlinked release directory: ${releases}`)
}

export async function managedReleases(releases: string): Promise<Release[]> {
  await assertReleaseRoot(releases)
  const result: Release[] = []
  for (const entry of await readdir(releases, { withFileTypes: true })) {
    if (!entry.name.startsWith(RELEASE_PREFIX)) continue
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      console.warn(`Keeping unmanaged release entry: ${join(releases, entry.name)}`)
      continue
    }
    const directory = join(releases, entry.name)
    const manifest = join(directory, 'snapshot.json')
    if (!(await exists(manifest))) {
      console.warn(`Keeping release without verified snapshot metadata: ${directory}`)
      continue
    }
    const parsed = releaseMetadataSchema.safeParse(JSON.parse(await readFile(manifest, 'utf8')))
    if (!parsed.success || releaseName(parsed.data) !== entry.name) {
      console.warn(`Keeping release with unrecognized snapshot metadata: ${directory}`)
      continue
    }
    result.push({ directory, metadata: parsed.data })
  }
  return result
}

export async function removeRelease(releases: string, release: Release): Promise<void> {
  await assertReleaseRoot(releases)
  if (
    dirname(resolve(release.directory)) !== resolve(releases) ||
    basename(release.directory) !== releaseName(release.metadata) ||
    (await lstat(release.directory)).isSymbolicLink() ||
    (await realpath(release.directory)) !== resolve(release.directory)
  )
    throw new Error(`Refusing to remove an unmanaged release path: ${release.directory}`)
  const stored = releaseMetadataSchema.parse(
    JSON.parse(await readFile(join(release.directory, 'snapshot.json'), 'utf8')),
  )
  if (JSON.stringify(stored) !== JSON.stringify(release.metadata))
    throw new Error(`Release metadata changed before cleanup: ${release.directory}`)
  await rm(release.directory, { recursive: true })
  console.log(`Removed old release: ${release.directory}`)
}

export async function withPackagingLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  await assertReleaseRoot(root)
  const path = join(root, 'packaging.lock')
  let file
  try {
    file = await open(path, 'wx')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new Error(
        `Another packaging run owns ${path}. If it was interrupted, confirm it has stopped before removing that lock file.`,
      )
    throw error
  }
  try {
    await file.writeFile(`${process.pid}\n`)
    return await action()
  } finally {
    await file.close()
    await unlink(path)
  }
}
