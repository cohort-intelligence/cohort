import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { PackageArch, PackagePlatform } from './packaging/releases'
import { stagePackagedArtifact } from './release/artifacts'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      arch: { type: 'string' },
      version: { type: 'string' },
      sha: { type: 'string' },
      'asset-name': { type: 'string' },
      'snapshot-name': { type: 'string' },
      'stage-dir': { type: 'string' },
    },
  })
  const platform = values.platform as PackagePlatform | undefined
  const arch = values.arch as PackageArch | undefined
  if (
    (platform !== 'darwin' && platform !== 'win-x64') ||
    (arch !== 'arm64' && arch !== 'x64') ||
    !values.version ||
    !values.sha ||
    !values['asset-name'] ||
    !values['snapshot-name'] ||
    !values['stage-dir']
  ) {
    throw new Error(
      'Required arguments: --platform <darwin|win-x64> --arch <arm64|x64> --version <semver> --sha <commit> --asset-name <name> --snapshot-name <name> --stage-dir <dir>.',
    )
  }

  const root = fileURLToPath(new URL('..', import.meta.url))
  const result = await stagePackagedArtifact({
    releasesDir: join(root, 'dist', 'releases'),
    stageDir: resolve(values['stage-dir']),
    platform,
    arch,
    version: values.version,
    sha: values.sha,
    assetName: values['asset-name'],
    snapshotName: values['snapshot-name'],
  })
  console.log(`Staged ${result.assetPath} and ${result.snapshotPath}`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
