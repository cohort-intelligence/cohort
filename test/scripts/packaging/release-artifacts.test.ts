import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { createPlatform } from '../../../scripts/packaging/platforms'
import { releaseName } from '../../../scripts/packaging/releases'
import {
  stagePackagedArtifact,
  verifyAndHashReleaseArtifacts,
  type ExpectedArtifact,
} from '../../../scripts/release/artifacts'
import { resolveReleasePlan } from '../../../scripts/resolve-release'
import { temporaryDirectory } from '../../support/project'

it.each([
  { branch: 'main', version: '0.2.0', shouldCreateRelease: true },
  {
    branch: 'Refine/Casing',
    version: '0.2.0-refine-casing.202612142136.g123456',
    shouldCreateRelease: false,
  },
])(
  'stages and verifies lowercase release assets on $branch',
  async ({ branch, version, shouldCreateRelease }) => {
    const baseVersion = '0.2.0'
    const sha = '123456abcdef'
    const builtAt = '2026-12-14T21:36:00.000Z'
    const plan = resolveReleasePlan({
      branch,
      sha,
      baseVersion,
      date: new Date(builtAt),
      changelog:
        '## [Unreleased]\n\n## [0.2.0] - 2026-12-14\n\n### Fixed\n\n- Use lowercase cohort.\n',
    })
    expect(plan).toMatchObject({
      version,
      shouldCreateRelease,
      title: `cohort ${version}`,
      winAssetName: `cohort-${version}-win-x64-Setup.exe`,
      macAssetName: `cohort-${version}-mac-arm64.zip`,
    })

    const root = await realpath(await temporaryDirectory())
    const releasesDir = join(root, 'releases')
    const stageDir = join(root, 'stage')
    const identity = {
      appId: 'dev.cohort.workspace',
      productName: 'cohort',
      packageName: 'cohort-desktop',
      windowsGuid: 'aaaaaaaa-bbbb-5ccc-8ddd-eeeeeeeeeeee',
    }
    const expected = [
      {
        platform: 'darwin',
        arch: 'arm64',
        assetName: plan.macAssetName,
        snapshotName: 'snapshot-mac-arm64.json',
      },
      {
        platform: 'win-x64',
        arch: 'x64',
        assetName: plan.winAssetName,
        snapshotName: 'snapshot-win-x64.json',
      },
    ] satisfies ExpectedArtifact[]

    const expectedHashes: string[] = []
    for (const artifact of expected) {
      const { platform, arch, assetName } = artifact
      const metadata = { version, revision: sha, dirty: false, builtAt, platform, arch }
      const directory = join(releasesDir, releaseName(metadata))
      const packagePath = createPlatform(platform, identity).artifactPath(directory, metadata)
      expect(basename(packagePath)).toBe(
        platform === 'darwin' ? `cohort-${version}-arm64-20261214T213600Z-${sha}.zip` : assetName,
      )
      await mkdir(directory, { recursive: true })
      await writeFile(packagePath, platform)
      await writeFile(join(directory, 'snapshot.json'), JSON.stringify(metadata))
      const staged = await stagePackagedArtifact({
        releasesDir,
        stageDir,
        sha,
        version,
        ...artifact,
      })
      expect(staged.assetPath).toBe(join(stageDir, assetName))
      expect(await readFile(staged.assetPath, 'utf8')).toBe(platform)
      expectedHashes.push(`${createHash('sha256').update(platform).digest('hex')}  ${assetName}`)
    }

    const { checksumPath } = await verifyAndHashReleaseArtifacts({
      directory: stageDir,
      version,
      sha,
      expected,
    })
    expect(await readFile(checksumPath, 'utf8')).toBe(`${expectedHashes.join('\n')}\n`)
  },
)
