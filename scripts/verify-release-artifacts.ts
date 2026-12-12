import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { verifyAndHashReleaseArtifacts } from './release/artifacts'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      version: { type: 'string' },
      sha: { type: 'string' },
      'win-asset-name': { type: 'string' },
      'mac-asset-name': { type: 'string' },
    },
  })
  if (
    !values.dir ||
    !values.version ||
    !values.sha ||
    !values['win-asset-name'] ||
    !values['mac-asset-name']
  ) {
    throw new Error(
      'Required arguments: --dir <path> --version <semver> --sha <commit> --win-asset-name <name> --mac-asset-name <name>.',
    )
  }

  const result = await verifyAndHashReleaseArtifacts({
    directory: resolve(values.dir),
    version: values.version,
    sha: values.sha,
    expected: [
      {
        platform: 'win-x64',
        arch: 'x64',
        assetName: values['win-asset-name'],
        snapshotName: 'snapshot-win-x64.json',
      },
      {
        platform: 'darwin',
        arch: 'arm64',
        assetName: values['mac-asset-name'],
        snapshotName: 'snapshot-mac-arm64.json',
      },
    ],
  })
  console.log(`Verified ${result.files.length} release files. Checksums: ${result.checksumPath}`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
