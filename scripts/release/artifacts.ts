import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRAND } from '../../src/shared/brand'
import {
  managedReleases,
  releaseMetadataSchema,
  releaseName,
  type PackageArch,
  type PackagePlatform,
  type ReleaseMetadata,
} from '../packaging/releases'

export interface ExpectedArtifact {
  platform: PackagePlatform
  arch: PackageArch
  assetName: string
  snapshotName: string
}

export function assertSnapshotMatches(
  metadata: ReleaseMetadata,
  expected: {
    version: string
    sha: string
    platform: PackagePlatform
    arch: PackageArch
  },
): void {
  if (metadata.version !== expected.version) {
    throw new Error(
      `Snapshot version mismatch for ${expected.platform}/${expected.arch}: expected "${expected.version}", got "${metadata.version}".`,
    )
  }
  if (metadata.platform !== expected.platform || metadata.arch !== expected.arch) {
    throw new Error(
      `Snapshot target mismatch: expected ${expected.platform}/${expected.arch}, got ${metadata.platform}/${metadata.arch}.`,
    )
  }
  if (metadata.dirty) {
    throw new Error(
      `Refusing dirty release snapshot for ${expected.platform}/${expected.arch} (${metadata.revision}).`,
    )
  }
  const normalizedSha = expected.sha.trim().toLowerCase()
  if (!normalizedSha.startsWith(metadata.revision.toLowerCase())) {
    throw new Error(
      `Snapshot revision mismatch for ${expected.platform}/${expected.arch}: snapshot revision "${metadata.revision}" does not match commit "${normalizedSha}".`,
    )
  }
}

export async function stagePackagedArtifact(options: {
  releasesDir: string
  stageDir: string
  platform: PackagePlatform
  arch: PackageArch
  version: string
  sha: string
  assetName: string
  snapshotName: string
}): Promise<{ assetPath: string; snapshotPath: string; metadata: ReleaseMetadata }> {
  const candidates = (await managedReleases(options.releasesDir)).filter(
    (entry) => entry.metadata.platform === options.platform && entry.metadata.arch === options.arch,
  )
  if (candidates.length !== 1) {
    throw new Error(
      `Expected exactly 1 managed release for ${options.platform}/${options.arch} under ${options.releasesDir}, found ${candidates.length}.`,
    )
  }
  const release = candidates[0]!
  assertSnapshotMatches(release.metadata, {
    version: options.version,
    sha: options.sha,
    platform: options.platform,
    arch: options.arch,
  })

  const sourceAsset = join(
    release.directory,
    options.platform === 'darwin'
      ? `${releaseName(release.metadata)}.zip`
      : `${BRAND.displayName}-${release.metadata.version}-win-x64-Setup.exe`,
  )
  const assetStats = await stat(sourceAsset)
  if (!assetStats.isFile() || assetStats.size === 0) {
    throw new Error(`Packaged asset is missing or empty: ${sourceAsset}`)
  }

  await mkdir(options.stageDir, { recursive: true })
  const assetPath = join(options.stageDir, options.assetName)
  const snapshotPath = join(options.stageDir, options.snapshotName)
  await copyFile(sourceAsset, assetPath)
  await copyFile(join(release.directory, 'snapshot.json'), snapshotPath)
  return { assetPath, snapshotPath, metadata: release.metadata }
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  hash.update(await readFile(filePath))
  return hash.digest('hex')
}

export async function verifyAndHashReleaseArtifacts(options: {
  directory: string
  version: string
  sha: string
  expected: ExpectedArtifact[]
  checksumFileName?: string
}): Promise<{ checksumPath: string; files: string[] }> {
  const revisions = new Set<string>()
  const hashLines: string[] = []
  const verifiedFiles: string[] = []

  const sorted = [...options.expected].sort((a, b) => a.assetName.localeCompare(b.assetName))
  for (const item of sorted) {
    const snapshotPath = join(options.directory, item.snapshotName)
    const assetPath = join(options.directory, item.assetName)
    const metadata = releaseMetadataSchema.parse(JSON.parse(await readFile(snapshotPath, 'utf8')))
    assertSnapshotMatches(metadata, {
      version: options.version,
      sha: options.sha,
      platform: item.platform,
      arch: item.arch,
    })
    revisions.add(metadata.revision)

    const assetStats = await stat(assetPath)
    if (!assetStats.isFile() || assetStats.size === 0) {
      throw new Error(`Release asset is missing or empty: ${assetPath}`)
    }
    const digest = await sha256File(assetPath)
    hashLines.push(`${digest}  ${item.assetName}`)
    verifiedFiles.push(assetPath, snapshotPath)
  }

  if (revisions.size !== 1) {
    throw new Error(
      `Release artifacts were built from inconsistent revisions: ${[...revisions].join(', ')}.`,
    )
  }

  const checksumPath = join(options.directory, options.checksumFileName ?? 'SHA256SUMS.txt')
  await writeFile(checksumPath, `${hashLines.join('\n')}\n`, 'utf8')
  verifiedFiles.push(checksumPath)
  return { checksumPath, files: verifiedFiles }
}
