import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { packageDesktop } from './packaging/pipeline'

export async function runDesktopPackaging(
  args: string[],
  host: Pick<NodeJS.Process, 'platform' | 'arch'> = process,
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      platform: { type: 'string' },
      version: { type: 'string' },
      install: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'Usage: npm run pack:mac -- [--install] [--version <semver>]\n' +
        '       npm run pack:win-x64 -- [--install] [--version <semver>]\n' +
        'Build and smoke-test the package, then remove older verified releases for this platform.\n' +
        'By default, the installed app is untouched.\n' +
        '--install also quits installed cohort instances, replaces the per-user installation,\n' +
        'and smoke-tests the installed copy. App data is retained.\n' +
        '--version overrides the packaged app version without modifying package.json.',
    )
    return
  }
  const platform = values.platform
  if (platform !== 'darwin' && platform !== 'win-x64')
    throw new Error('Use npm run pack:mac or npm run pack:win-x64.')
  const { arch } = host
  if (
    host.platform !== (platform === 'darwin' ? 'darwin' : 'win32') ||
    (platform === 'darwin' ? arch !== 'arm64' && arch !== 'x64' : arch !== 'x64')
  )
    throw new Error(
      `Run packaging on ${platform === 'darwin' ? 'an Apple Silicon or Intel Mac' : 'Windows with x64 Node.js'}; cross-compilation is not supported.`,
    )
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported architecture: ${arch}`)
  await packageDesktop({
    root: fileURLToPath(new URL('..', import.meta.url)),
    platform,
    arch,
    install: values.install ?? false,
    ...(values.version ? { versionOverride: values.version } : {}),
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runDesktopPackaging(process.argv.slice(2)).catch((error: unknown) => {
    console.error(
      error instanceof AggregateError
        ? error
        : error instanceof Error
          ? error.message
          : String(error),
    )
    process.exitCode = 1
  })
}
