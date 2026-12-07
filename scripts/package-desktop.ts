import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { packageDesktop } from './packaging/pipeline'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      version: { type: 'string' },
      install: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'Usage: npm run pack:mac -- [--no-install] [--version <semver>]\n' +
        '       npm run pack:win-x64 -- [--no-install] [--version <semver>]\n' +
        'Build and smoke-test, stop old Cohort instances, replace the per-user installation,\n' +
        'then remove older verified releases for this platform. App data is retained.\n' +
        '--no-install only packages and replaces old release outputs; the installed app is untouched.\n' +
        '--version overrides the packaged app version without modifying package.json.\n' +
        '--install is accepted for compatibility and is already the default.',
    )
    return
  }
  const platform = values.platform
  if (platform !== 'darwin' && platform !== 'win-x64')
    throw new Error('Use npm run pack:mac or npm run pack:win-x64.')
  const arch = process.arch
  if (
    process.platform !== (platform === 'darwin' ? 'darwin' : 'win32') ||
    (platform === 'darwin' ? arch !== 'arm64' && arch !== 'x64' : arch !== 'x64')
  )
    throw new Error(
      `Run packaging on ${platform === 'darwin' ? 'an Apple Silicon or Intel Mac' : 'Windows with x64 Node.js'}; cross-compilation is not supported.`,
    )
  if (values.install && values['no-install'])
    throw new Error('Choose --install or --no-install, not both.')
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported architecture: ${arch}`)
  await packageDesktop({
    root: fileURLToPath(new URL('..', import.meta.url)),
    platform,
    arch,
    install: !values['no-install'],
    ...(values.version ? { versionOverride: values.version } : {}),
  })
}

main().catch((error: unknown) => {
  console.error(
    error instanceof AggregateError
      ? error
      : error instanceof Error
        ? error.message
        : String(error),
  )
  process.exitCode = 1
})
