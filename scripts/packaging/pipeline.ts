import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { BRAND } from '../../src/shared/brand'
import { run, runBuilder } from './commands'
import { createPlatform } from './platforms'
import { stopApplications } from './processes'
import {
  managedReleases,
  releaseMetadataSchema,
  releaseName,
  removeRelease,
  withPackagingLock,
  type PackageArch,
  type PackagePlatform,
} from './releases'

export interface PackagingStages {
  prepare(): Promise<void>
  packageApp(): Promise<void>
  verifyApp(): Promise<void>
  createArtifact(): Promise<void>
  stopApps(): Promise<void>
  installApp(): Promise<void>
  verifyInstallation(): Promise<void>
  cleanup(): Promise<void>
}

export async function runPackagingStages(stages: PackagingStages, install: boolean): Promise<void> {
  const names: (keyof PackagingStages)[] = [
    'prepare',
    'packageApp',
    'verifyApp',
    'createArtifact',
    'stopApps',
    ...(install ? (['installApp', 'verifyInstallation'] as const) : []),
    'cleanup',
  ]
  for (const name of names) {
    console.log(`\n[packaging] ${name}`)
    await stages[name]()
  }
}

export function builderArguments(options: {
  cliPath: string
  args: string[]
  arch: PackageArch
  root: string
  output: string
  versionOverride?: string
}): string[] {
  return [
    options.cliPath,
    ...options.args,
    `--${options.arch}`,
    '--publish',
    'never',
    `--config.extends=${join(options.root, 'electron-builder.yml')}`,
    `--config.directories.output=${options.output}`,
    ...(options.versionOverride
      ? [`--config.extraMetadata.version=${options.versionOverride}`]
      : []),
  ]
}

export async function packageDesktop(options: {
  root: string
  platform: PackagePlatform
  arch: PackageArch
  install: boolean
  versionOverride?: string
}): Promise<void> {
  const { root, platform, arch, install, versionOverride } = options
  const npmCli = process.env.npm_execpath
  if (!npmCli) throw new Error('Run packaging with npm run pack:mac or npm run pack:win-x64.')
  const runNpm = (args: string[], environment: NodeJS.ProcessEnv = {}): void =>
    run(process.execPath, [npmCli, ...args], {
      cwd: root,
      env: { ...process.env, ...environment },
    })
  const packageVersion = z
    .object({ version: releaseMetadataSchema.shape.version })
    .parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).version
  const metadata = releaseMetadataSchema.parse({
    version: versionOverride ?? packageVersion,
    revision: execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
    ),
    builtAt: new Date().toISOString(),
    platform,
    arch,
  })
  const config = z
    .object({
      appId: z.literal(BRAND.appId),
      productName: z.literal(BRAND.displayName),
      nsis: z.object({ guid: z.uuid() }),
    })
    .parse(parse(await readFile(join(root, 'electron-builder.yml'), 'utf8')))
  const identity = {
    appId: config.appId,
    productName: config.productName,
    windowsGuid: config.nsis.guid,
    packageName: z
      .object({ name: z.string().min(1) })
      .parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).name,
  }
  const releases = join(root, 'dist', 'releases')
  await mkdir(releases, { recursive: true })
  await withPackagingLock(releases, async () => {
    const output = join(releases, releaseName(metadata))
    const old = (await managedReleases(releases)).filter(
      (release) => release.metadata.platform === platform && release.directory !== output,
    )
    await mkdir(output)
    const target = createPlatform(platform, identity)
    const app = target.appPath(output, arch)
    const artifact = target.artifactPath(output, metadata)
    const require = createRequire(import.meta.url)
    const builder = (args: string[]): Promise<void> =>
      runBuilder(
        process.execPath,
        builderArguments({
          cliPath: require.resolve('electron-builder/cli.js'),
          args,
          arch,
          root,
          output,
          versionOverride,
        }),
        { cwd: root },
      )
    const smokeTest = (path: string): void =>
      runNpm(
        ['exec', '--no', '--', 'playwright', 'test', 'test/desktop/packaged.desktop.spec.ts'],
        {
          COHORT_PACKAGED_APP: path,
        },
      )
    let installations: Awaited<ReturnType<typeof target.installations>> | undefined
    let verified = false
    let installedVerified = false
    try {
      await runPackagingStages(
        {
          prepare: async () => {
            for (const script of [
              'typecheck',
              'test:packaging',
              'setup:electron',
              'notices',
              'build',
            ])
              runNpm(['run', script])
          },
          packageApp: async () => {
            await builder([platform === 'darwin' ? '--mac' : '--win', '--dir'])
          },
          verifyApp: async () => {
            await access(target.executable(app), constants.X_OK)
            await target.verify(app)
            smokeTest(app)
          },
          createArtifact: async () => {
            if (platform === 'darwin')
              run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, artifact])
            else await builder(['--win', 'nsis', '--prepackaged', app])
            await access(artifact)
            await writeFile(join(output, 'snapshot.json'), JSON.stringify(metadata, null, 2) + '\n')
            verified = true
          },
          stopApps: async () => {
            installations = install ? await target.installations() : undefined
            const roots = [
              ...(installations?.existing ?? []),
              ...old.map((release) => target.appPath(release.directory, release.metadata.arch)),
            ]
            await stopApplications(roots, platform)
          },
          installApp: async () => {
            if (!installations) throw new Error('Install locations were not checked.')
            await target.install(app, artifact, installations)
          },
          verifyInstallation: async () => {
            if (!installations) throw new Error('Install location is unavailable.')
            await target.verifyPayload(app, installations.destination)
            smokeTest(installations.destination)
            installedVerified = true
          },
          cleanup: async () => {
            if (installations) await target.cleanupInstallations(installations)
            for (const release of old) await removeRelease(releases, release)
          },
        },
        install,
      )
    } catch (error) {
      if (installations?.changed && !installedVerified) {
        try {
          await target.rollbackInstallation(installations)
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Packaging failed and the previous application could not be restored. Backup: ${installations.backup ?? '(first installation)'}`,
          )
        }
      }
      throw error
    } finally {
      if (!verified) await rm(output, { recursive: true })
    }
    console.log(
      `\nStandalone app: ${app}\n${platform === 'darwin' ? 'ZIP' : 'Installer'}: ${artifact}\n` +
        (installations ? `Installed: ${installations.destination}\n` : '') +
        'Only this verified release is retained for the target platform. App data is unchanged.\n' +
        'Git and installed Node/npm are required for development; Copilot access requires sign-in.',
    )
  })
}
