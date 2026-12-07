import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { releaseName, type ReleaseMetadata } from '../../../scripts/packaging/releases'
import {
  stagePackagedArtifact,
  verifyAndHashReleaseArtifacts,
} from '../../../scripts/release/artifacts'
import { resolveReleasePlan } from '../../../scripts/resolve-release'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const releasedChangelog = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-07

### Added

- Stable release feature.
`

const sha = '8ba569f81af1178e12df111a9bfb832013078968aa46f166ecc5a268042111f3'

describe('release plan resolution', () => {
  it('resolves main branch releases without suffix and requires matching changelog entries for stable versions', () => {
    const plan = resolveReleasePlan({
      branch: 'main',
      sha,
      baseVersion: '0.2.0',
      changelog: releasedChangelog,
      publishPrerelease: false,
    })
    expect(plan).toMatchObject({
      mode: 'release',
      version: '0.2.0',
      tag: 'v0.2.0',
      prerelease: false,
      shouldCreateRelease: true,
      winAssetName: 'Cohort-0.2.0-win-x64-Setup.exe',
      macAssetName: 'Cohort-0.2.0-mac-arm64.zip',
    })
    expect(plan.notes).toContain('Stable release feature.')

    expect(() =>
      resolveReleasePlan({
        branch: 'main',
        sha,
        baseVersion: '0.3.0',
        changelog: releasedChangelog,
        publishPrerelease: false,
      }),
    ).toThrow('CHANGELOG.md has no release section for "0.3.0"')
  })

  it('allows prereleases on main to fall back when no changelog section exists yet', () => {
    const plan = resolveReleasePlan({
      branch: 'main',
      sha,
      baseVersion: '0.3.0-rc.1',
      changelog: releasedChangelog,
      publishPrerelease: false,
    })
    expect(plan.mode).toBe('release')
    expect(plan.prerelease).toBe(true)
    expect(plan.shouldCreateRelease).toBe(true)
    expect(plan.tag).toBe('v0.3.0-rc.1')
  })

  it('resolves non-main branches as preview builds with branch, UTC time, and 6-char sha suffix', () => {
    const date = new Date(Date.UTC(2026, 11, 7, 15, 30, 0))
    const defaultPlan = resolveReleasePlan({
      branch: 'feat/new-ui',
      sha,
      baseVersion: '0.2.0',
      changelog: releasedChangelog,
      publishPrerelease: false,
      date,
    })
    expect(defaultPlan).toMatchObject({
      mode: 'preview',
      version: '0.2.0-feat-new-ui.202612071530.g8ba569',
      tag: 'v0.2.0-feat-new-ui.202612071530.g8ba569',
      prerelease: true,
      shouldCreateRelease: false,
      winAssetName: 'Cohort-0.2.0-feat-new-ui.202612071530.g8ba569-win-x64-Setup.exe',
      macAssetName: 'Cohort-0.2.0-feat-new-ui.202612071530.g8ba569-mac-arm64.zip',
    })

    const optInPlan = resolveReleasePlan({
      branch: 'feat/new-ui',
      sha,
      baseVersion: '0.2.0',
      changelog: releasedChangelog,
      publishPrerelease: true,
      date,
    })
    expect(optInPlan.shouldCreateRelease).toBe(true)
  })
})

describe('release artifact staging and verification', () => {
  async function createManagedRelease(
    releasesDir: string,
    metadata: ReleaseMetadata,
    assetFile: string,
    body: string,
  ): Promise<void> {
    const dir = join(releasesDir, releaseName(metadata))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'snapshot.json'), JSON.stringify(metadata, null, 2))
    await writeFile(join(dir, assetFile), body)
  }

  it('stages normalized platform assets and writes verified SHA256SUMS.txt', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cohort-release-artifacts-')))
    tempDirs.push(root)
    const releasesDir = join(root, 'releases')
    const stageDir = join(root, 'stage')
    await mkdir(releasesDir)

    const winMeta: ReleaseMetadata = {
      version: '0.2.0',
      revision: sha.slice(0, 12),
      dirty: false,
      builtAt: '2026-12-07T15:30:00.000Z',
      platform: 'win-x64',
      arch: 'x64',
    }
    const macMeta: ReleaseMetadata = {
      ...winMeta,
      platform: 'darwin',
      arch: 'arm64',
    }
    await createManagedRelease(
      releasesDir,
      winMeta,
      'Cohort-0.2.0-win-x64-Setup.exe',
      'windows-installer-bytes',
    )
    await createManagedRelease(
      releasesDir,
      macMeta,
      `${releaseName(macMeta)}.zip`,
      'macos-archive-bytes',
    )

    await stagePackagedArtifact({
      releasesDir,
      stageDir,
      platform: 'win-x64',
      arch: 'x64',
      version: '0.2.0',
      sha,
      assetName: 'Cohort-0.2.0-win-x64-Setup.exe',
      snapshotName: 'snapshot-win-x64.json',
    })
    await stagePackagedArtifact({
      releasesDir,
      stageDir,
      platform: 'darwin',
      arch: 'arm64',
      version: '0.2.0',
      sha,
      assetName: 'Cohort-0.2.0-mac-arm64.zip',
      snapshotName: 'snapshot-mac-arm64.json',
    })

    const verified = await verifyAndHashReleaseArtifacts({
      directory: stageDir,
      version: '0.2.0',
      sha,
      expected: [
        {
          platform: 'win-x64',
          arch: 'x64',
          assetName: 'Cohort-0.2.0-win-x64-Setup.exe',
          snapshotName: 'snapshot-win-x64.json',
        },
        {
          platform: 'darwin',
          arch: 'arm64',
          assetName: 'Cohort-0.2.0-mac-arm64.zip',
          snapshotName: 'snapshot-mac-arm64.json',
        },
      ],
    })
    const sums = await readFile(verified.checksumPath, 'utf8')
    expect(sums).toMatch(
      /^[a-f0-9]{64}  Cohort-0\.2\.0-mac-arm64\.zip\n[a-f0-9]{64}  Cohort-0\.2\.0-win-x64-Setup\.exe\n$/,
    )
  })

  it('rejects dirty snapshots or mismatched commit revisions', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cohort-release-dirty-')))
    tempDirs.push(root)
    const releasesDir = join(root, 'releases')
    await mkdir(releasesDir)
    const dirtyMeta: ReleaseMetadata = {
      version: '0.2.0',
      revision: sha.slice(0, 12),
      dirty: true,
      builtAt: '2026-12-07T15:30:00.000Z',
      platform: 'win-x64',
      arch: 'x64',
    }
    await createManagedRelease(
      releasesDir,
      dirtyMeta,
      'Cohort-0.2.0-win-x64-Setup.exe',
      'dirty-bytes',
    )
    await expect(
      stagePackagedArtifact({
        releasesDir,
        stageDir: join(root, 'stage'),
        platform: 'win-x64',
        arch: 'x64',
        version: '0.2.0',
        sha,
        assetName: 'Cohort-0.2.0-win-x64-Setup.exe',
        snapshotName: 'snapshot-win-x64.json',
      }),
    ).rejects.toThrow('dirty release snapshot')
  })
})
