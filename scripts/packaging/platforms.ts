import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, cp, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { capture, exists, powershell, run } from './commands'
import {
  releaseName,
  type PackageArch,
  type PackagePlatform,
  type ReleaseMetadata,
} from './releases'

interface Identity {
  appId: string
  productName: string
  packageName: string
  windowsGuid: string
}
export interface Installations {
  destination: string
  existing: string[]
  backup?: string
  changed?: boolean
}

export function createPlatform(
  platform: PackagePlatform,
  identity: Identity,
  locations: { home?: string; systemApplications?: string; localAppData?: string } = {},
) {
  const mac = platform === 'darwin'
  const home = locations.home ?? homedir()
  const resources = (app: string): string =>
    mac ? join(app, 'Contents', 'Resources', 'app') : join(app, 'resources', 'app')
  const executable = (app: string): string =>
    mac
      ? join(app, 'Contents', 'MacOS', identity.productName)
      : join(app, `${identity.productName}.exe`)
  const appPackage = async (app: string) =>
    z
      .object({ name: z.string(), version: z.string() })
      .parse(JSON.parse(await readFile(join(resources(app), 'package.json'), 'utf8')))
  const owned = async (app: string): Promise<boolean> => {
    if (!(await exists(app))) return false
    if ((await lstat(app)).isSymbolicLink())
      throw new Error(`Refusing a symlinked application: ${app}`)
    if (!(await exists(join(resources(app), 'package.json')))) return false
    if ((await appPackage(app)).name !== identity.packageName) return false
    return (
      !mac ||
      capture('/usr/bin/plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        join(app, 'Contents', 'Info.plist'),
      ]) === identity.appId
    )
  }
  const assertOwned = async (app: string): Promise<void> => {
    const fromHome = relative(resolve(app), resolve(home))
    const fromCheckout = relative(resolve(app), resolve(process.cwd()))
    if (
      !fromHome ||
      (!isAbsolute(fromHome) && !fromHome.startsWith(`..${sep}`) && fromHome !== '..') ||
      !fromCheckout ||
      (!isAbsolute(fromCheckout) &&
        !fromCheckout.startsWith(`..${sep}`) &&
        fromCheckout !== '..') ||
      !(await owned(app))
    )
      throw new Error(`Refusing to replace or delete an unrecognized application: ${app}`)
    const canonical = await realpath(app)
    const expected = resolve(app)
    if (mac ? canonical !== expected : canonical.toLowerCase() !== expected.toLowerCase())
      throw new Error(`Refusing a symlinked application path: ${app}`)
  }
  const verify = async (app: string): Promise<void> => {
    await assertOwned(app)
    await access(executable(app), constants.X_OK)
    if (mac) run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  }
  const verifyPayload = async (source: string, destination: string): Promise<void> => {
    await verify(destination)
    for (const file of ['package.json', 'out/main/index.js', 'out/renderer/index.html']) {
      const [expected, actual] = await Promise.all([
        readFile(join(resources(source), file)),
        readFile(join(resources(destination), file)),
      ])
      if (!expected.equals(actual))
        throw new Error(`Installed payload does not match the verified build: ${file}`)
    }
  }
  const registeredWindowsLocations = () =>
    z.array(z.object({ path: z.string().min(1), scope: z.enum(['user', 'machine']) })).parse(
      JSON.parse(
        powershell(
          `
          $paths = @()
          foreach ($software in @(
            'HKCU:\\Software', 'HKCU:\\Software\\WOW6432Node',
            'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node'
          )) {
            $settings = $software + '\\' + $env:COHORT_PACKAGING_GUID
            if (!(Test-Path -LiteralPath $settings)) { continue }
            $location = (Get-ItemProperty -LiteralPath $settings).InstallLocation
            if ($location) {
              $scope = if ($software.StartsWith('HKCU:')) { 'user' } else { 'machine' }
              $paths += @{ path = [string]$location; scope = $scope }
            }
          }
          ConvertTo-Json -InputObject @($paths) -Compress
          `,
          { COHORT_PACKAGING_GUID: identity.windowsGuid },
        ),
      ),
    )
  return {
    appPath: (output: string, arch: PackageArch): string =>
      mac
        ? join(output, arch === 'arm64' ? 'mac-arm64' : 'mac', `${identity.productName}.app`)
        : join(output, 'win-unpacked'),
    artifactPath: (output: string, metadata: ReleaseMetadata): string =>
      join(
        output,
        mac
          ? `${releaseName(metadata)}.zip`
          : `${identity.productName}-${metadata.version}-win-x64-Setup.exe`,
      ),
    executable,
    verify,
    verifyPayload,
    installations: async (): Promise<Installations> => {
      const existing: string[] = []
      let destination: string
      if (mac) {
        destination = join(home, 'Applications', `${identity.productName}.app`)
        for (const parent of [
          join(home, 'Applications'),
          locations.systemApplications ?? '/Applications',
        ]) {
          if (!(await exists(parent))) continue
          for (const entry of await readdir(parent, { withFileTypes: true })) {
            if (!entry.isDirectory() || !entry.name.endsWith('.app')) continue
            const path = join(parent, entry.name)
            if (await owned(path)) existing.push(path)
          }
        }
      } else {
        const local = locations.localAppData ?? process.env.LOCALAPPDATA
        if (!local) throw new Error('LOCALAPPDATA is required for per-user Windows installation.')
        const registered = registeredWindowsLocations()
        for (const entry of registered) {
          await assertOwned(entry.path)
          if (entry.scope === 'machine')
            throw new Error(
              `A system-wide ${identity.productName} installation exists at ${entry.path}. Uninstall it before a per-user upgrade, or use --no-install.`,
            )
          if (!existing.some((path) => path.toLowerCase() === entry.path.toLowerCase()))
            existing.push(entry.path)
        }
        const standard = join(local, 'Programs', identity.productName)
        destination = existing[0] ?? standard
        if (
          !existing.some((path) => path.toLowerCase() === standard.toLowerCase()) &&
          (await exists(standard))
        ) {
          await assertOwned(standard)
          existing.push(standard)
        }
      }
      if (await exists(destination)) {
        await assertOwned(destination)
        if (!existing.includes(destination)) existing.push(destination)
      }
      for (const path of existing) {
        await assertOwned(path)
        await access(dirname(path), constants.W_OK)
      }
      return { destination, existing: [...new Set(existing)] }
    },
    install: async (app: string, artifact: string, installation: Installations): Promise<void> => {
      const { destination } = installation
      await mkdir(dirname(destination), { recursive: true })
      const backup = async (): Promise<void> => {
        if (!(await exists(destination))) return
        await assertOwned(destination)
        const path = join(
          dirname(destination),
          `.${identity.productName}-previous-${randomUUID()}${mac ? '.app' : ''}`,
        )
        if (mac) await rename(destination, path)
        else
          await cp(destination, path, {
            recursive: true,
            force: false,
            errorOnExist: true,
          })
        installation.backup = path
      }
      if (mac) {
        const staged = join(
          dirname(destination),
          `.${identity.productName}-new-${randomUUID()}.app`,
        )
        try {
          run('/usr/bin/ditto', [app, staged])
          await verifyPayload(app, staged)
          await backup()
          installation.changed = true
          await rename(staged, destination)
        } finally {
          if (await exists(staged)) await rm(staged, { recursive: true })
        }
      } else {
        await backup()
        installation.changed = true
        run(artifact, ['/S', '/currentuser', `/D=${destination}`], {
          windowsHide: true,
          windowsVerbatimArguments: true,
          timeout: 120_000,
        })
      }
      await verifyPayload(app, destination)
    },
    rollbackInstallation: async (installation: Installations): Promise<void> => {
      if (!installation.changed) return
      if (await exists(installation.destination)) {
        await assertOwned(installation.destination)
        await rm(installation.destination, { recursive: true })
      }
      if (installation.backup) {
        await assertOwned(installation.backup)
        await rename(installation.backup, installation.destination)
        console.warn(`Restored the previous application: ${installation.destination}`)
      }
    },
    cleanupInstallations: async (installation: Installations): Promise<void> => {
      for (const path of [
        ...(installation.backup ? [installation.backup] : []),
        ...installation.existing.filter((path) => path !== installation.destination),
      ]) {
        await assertOwned(path)
        await rm(path, { recursive: true })
        console.log(`Removed old application: ${path}`)
      }
    },
  }
}
