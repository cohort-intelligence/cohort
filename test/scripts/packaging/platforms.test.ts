import { cpSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { capture, exists, powershell, run } from '../../../scripts/packaging/commands'
import { createPlatform } from '../../../scripts/packaging/platforms'

vi.mock('../../../scripts/packaging/commands', async (original) => ({
  ...(await original<typeof import('../../../scripts/packaging/commands')>()),
  capture: vi.fn(),
  powershell: vi.fn(),
  run: vi.fn(),
}))

let directory: string
const identity = {
  appId: 'dev.cohort.workspace',
  productName: 'Cohort',
  packageName: 'cohort-desktop',
  windowsGuid: 'aaaaaaaa-bbbb-5ccc-8ddd-eeeeeeeeeeee',
}

async function application(
  path: string,
  contents: string,
  mac = true,
  name = identity.packageName,
) {
  const resources = mac
    ? join(path, 'Contents', 'Resources', 'app')
    : join(path, 'resources', 'app')
  const executable = mac ? join(path, 'Contents', 'MacOS', 'Cohort') : join(path, 'Cohort.exe')
  await mkdir(join(resources, 'out', 'main'), { recursive: true })
  await mkdir(join(resources, 'out', 'renderer'), { recursive: true })
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'executable')
  await chmod(executable, 0o755)
  await writeFile(join(resources, 'package.json'), JSON.stringify({ name, version: '0.1.0' }))
  await writeFile(join(resources, 'out', 'main', 'index.js'), contents)
  await writeFile(join(resources, 'out', 'renderer', 'index.html'), contents)
}

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'cohort-packaging-platform-')))
  vi.mocked(capture).mockReturnValue(identity.appId)
  vi.mocked(powershell).mockReturnValue('[]')
  vi.mocked(run).mockImplementation((command, args) => {
    if (command === '/usr/bin/ditto') cpSync(args[0]!, args[1]!, { recursive: true })
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  await rm(directory, { recursive: true, force: true })
})

describe('application path protection', () => {
  it.skipIf(process.platform !== 'win32')(
    'accepts an owned app on a different drive from the home and checkout directories',
    async () => {
      const app = join(directory, 'Cohort')
      const protectedDirectory = join(
        parse(directory).root.toLowerCase() === 'c:\\' ? 'D:\\' : 'C:\\',
        'cohort-packaging-protected',
      )
      vi.spyOn(process, 'cwd').mockReturnValue(protectedDirectory)
      const target = createPlatform('win-x64', identity, { home: protectedDirectory })
      await application(app, 'new', false)
      await expect(target.verify(app)).resolves.toBeUndefined()
    },
  )

  it.each([
    { location: 'home', nested: false },
    { location: 'home', nested: true },
    { location: 'checkout', nested: false },
    { location: 'checkout', nested: true },
  ] as const)(
    'refuses the $location directory or its ancestor as an app (nested: $nested)',
    async ({ location, nested }) => {
      const app = join(directory, 'Cohort')
      const protectedDirectory = nested ? join(app, 'nested') : app
      vi.spyOn(process, 'cwd').mockReturnValue(
        location === 'checkout' ? protectedDirectory : join(directory, 'checkout'),
      )
      const target = createPlatform('win-x64', identity, {
        home: location === 'home' ? protectedDirectory : join(directory, 'home'),
      })
      await application(app, 'new', false)
      await expect(target.verify(app)).rejects.toThrow('unrecognized application')
      expect(await exists(app)).toBe(true)
      expect(run).not.toHaveBeenCalled()
    },
  )
})

describe('macOS replacement installation', () => {
  const platform = () =>
    createPlatform('darwin', identity, {
      home: join(directory, 'home'),
      systemApplications: join(directory, 'Applications'),
    })

  it('replaces the stable app and removes recognized duplicate bundles only after verification', async () => {
    const target = platform()
    const source = join(directory, 'new', 'Cohort.app')
    const destination = join(directory, 'home', 'Applications', 'Cohort.app')
    const duplicate = join(directory, 'Applications', 'Cohort old.app')
    const foreign = join(directory, 'home', 'Applications', 'Other.app')
    await application(source, 'new')
    await application(destination, 'old')
    await application(duplicate, 'older')
    await application(foreign, 'foreign', true, 'unrelated-app')
    const installations = await target.installations()
    expect(installations.existing).toEqual(expect.arrayContaining([destination, duplicate]))
    await target.install(source, 'artifact.zip', installations)
    expect(await exists(duplicate)).toBe(true)
    expect(await exists(installations.backup!)).toBe(true)
    await target.verifyPayload(source, destination)
    await target.cleanupInstallations(installations)
    expect(await exists(duplicate)).toBe(false)
    expect(await exists(installations.backup!)).toBe(false)
    expect(await exists(foreign)).toBe(true)
  })

  it('keeps the old app unchanged if preparing the new copy fails', async () => {
    const target = platform()
    const source = join(directory, 'new', 'Cohort.app')
    const destination = join(directory, 'home', 'Applications', 'Cohort.app')
    await application(source, 'new')
    await application(destination, 'old')
    const installations = await target.installations()
    vi.mocked(run).mockImplementation((command) => {
      if (command === '/usr/bin/ditto') throw new Error('copy failed')
    })
    await expect(target.install(source, 'artifact.zip', installations)).rejects.toThrow(
      'copy failed',
    )
    expect(installations.changed).toBeUndefined()
    expect(
      await readFile(join(destination, 'Contents/Resources/app/out/main/index.js'), 'utf8'),
    ).toBe('old')
  })

  it('restores the previous bundle when installed verification fails', async () => {
    const target = platform()
    const source = join(directory, 'new', 'Cohort.app')
    const destination = join(directory, 'home', 'Applications', 'Cohort.app')
    await application(source, 'new')
    await application(destination, 'old')
    const installations = await target.installations()
    await target.install(source, 'artifact.zip', installations)
    await target.rollbackInstallation(installations)
    expect(
      await readFile(join(destination, 'Contents/Resources/app/out/main/index.js'), 'utf8'),
    ).toBe('old')
  })

  it('does not replace an unrelated app occupying the stable installation path', async () => {
    await application(
      join(directory, 'home', 'Applications', 'Cohort.app'),
      'foreign',
      true,
      'another-app',
    )
    await expect(platform().installations()).rejects.toThrow('unrecognized application')
  })

  it('refuses application paths through a symlinked parent', async () => {
    const parent = join(directory, 'real-applications')
    const linked = join(directory, 'linked-applications')
    await application(join(parent, 'Cohort.app'), 'old')
    await symlink(parent, linked, 'junction')
    await expect(platform().verify(join(linked, 'Cohort.app'))).rejects.toThrow(
      'symlinked application path',
    )
    expect(await exists(join(parent, 'Cohort.app'))).toBe(true)
  })

  it('checks payload identity even when the old and new app versions are identical', async () => {
    const source = join(directory, 'new', 'Cohort.app')
    const destination = join(directory, 'old', 'Cohort.app')
    await application(source, 'new')
    await application(destination, 'old')
    await expect(platform().verifyPayload(source, destination)).rejects.toThrow(
      'Installed payload does not match',
    )
  })
})

describe('Windows replacement installation', () => {
  it('uses the Cohort installation path for a fresh per-user install', async () => {
    const home = join(directory, 'home')
    const localAppData = join(home, 'AppData', 'Local')
    const target = createPlatform('win-x64', identity, { home, localAppData })

    await expect(target.installations()).resolves.toEqual({
      destination: join(localAppData, 'Programs', 'Cohort'),
      existing: [],
    })
    expect(powershell).toHaveBeenCalledWith(expect.any(String), {
      COHORT_PACKAGING_GUID: identity.windowsGuid,
    })
  })

  it.each([false, true])(
    'does not overwrite a different package at the installation path (registered: %s)',
    async (registered) => {
      const home = join(directory, 'home')
      const localAppData = join(home, 'AppData', 'Local')
      const destination = join(localAppData, 'Programs', 'Cohort')
      await application(destination, 'keep', false, 'another-desktop-app')
      if (registered)
        vi.mocked(powershell).mockReturnValue(
          JSON.stringify([{ path: destination, scope: 'user' }]),
        )
      const target = createPlatform('win-x64', identity, { home, localAppData })

      await expect(target.installations()).rejects.toThrow('unrecognized application')
      expect(await readFile(join(destination, 'resources/app/out/main/index.js'), 'utf8')).toBe(
        'keep',
      )
      expect(run).not.toHaveBeenCalled()
    },
  )

  it('upgrades the registered per-user location using the verified installer without quoting /D or launching the app', async () => {
    const home = join(directory, 'home')
    const local = join(home, 'AppData', 'Local')
    const destination = join(home, 'Custom Programs', 'Cohort')
    const source = join(directory, 'win-unpacked')
    const target = createPlatform('win-x64', identity, { home, localAppData: local })
    await application(source, 'new', false)
    await application(destination, 'old', false)
    vi.mocked(powershell).mockReturnValue(JSON.stringify([{ path: destination, scope: 'user' }]))
    const installations = await target.installations()
    expect(installations.destination).toBe(destination)
    vi.mocked(run).mockImplementation((_command, args) => {
      if (args[0] === '/S') cpSync(source, destination, { recursive: true })
    })
    await target.install(source, join(directory, 'Cohort-Setup.exe'), installations)
    expect(run).toHaveBeenCalledWith(
      join(directory, 'Cohort-Setup.exe'),
      ['/S', '/currentuser', `/D=${destination}`],
      expect.objectContaining({ windowsVerbatimArguments: true, timeout: 120_000 }),
    )
    await target.verifyPayload(source, destination)
    await target.cleanupInstallations(installations)
    expect(await exists(installations.backup!)).toBe(false)
  })

  it('refuses a system-wide installation instead of silently creating another per-user copy', async () => {
    const home = join(directory, 'home')
    const destination = join(directory, 'Program Files', 'Cohort')
    const target = createPlatform('win-x64', identity, {
      home,
      localAppData: join(home, 'AppData', 'Local'),
    })
    await application(destination, 'old', false)
    vi.mocked(powershell).mockReturnValue(JSON.stringify([{ path: destination, scope: 'machine' }]))
    await expect(target.installations()).rejects.toThrow('system-wide Cohort installation')
    expect(run).not.toHaveBeenCalled()
    expect(await exists(destination)).toBe(true)
  })

  it('restores the previous Windows payload after a silent installer failure and retains app data', async () => {
    const home = join(directory, 'home')
    const destination = join(home, 'AppData', 'Local', 'Programs', 'Cohort')
    const source = join(directory, 'win-unpacked')
    const data = join(home, 'AppData', 'Roaming', 'Cohort')
    await mkdir(data, { recursive: true })
    await writeFile(join(data, 'history.json'), 'keep')
    await application(source, 'new', false)
    await application(destination, 'old', false)
    const target = createPlatform('win-x64', identity, {
      home,
      localAppData: join(home, 'AppData', 'Local'),
    })
    const installations = await target.installations()
    vi.mocked(run).mockImplementation(() => {
      cpSync(source, destination, { recursive: true })
      throw new Error('installer failed')
    })
    await expect(target.install(source, 'Cohort-Setup.exe', installations)).rejects.toThrow(
      'installer failed',
    )
    await target.rollbackInstallation(installations)
    expect(await readFile(join(destination, 'resources/app/out/main/index.js'), 'utf8')).toBe('old')
    expect(await readFile(join(data, 'history.json'), 'utf8')).toBe('keep')
  })
})
