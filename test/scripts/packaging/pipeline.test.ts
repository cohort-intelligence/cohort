import { ChildProcess, spawn } from 'node:child_process'
import { platform } from 'node:os'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBuilder } from '../../../scripts/packaging/commands'
import {
  builderArguments,
  runPackagingStages,
  type PackagingStages,
} from '../../../scripts/packaging/pipeline'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: vi.fn(),
}))

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn().mockResolvedValue(undefined),
}))

const order: (keyof PackagingStages)[] = [
  'prepare',
  'packageApp',
  'verifyApp',
  'createArtifact',
  'stopApps',
  'installApp',
  'verifyInstallation',
  'cleanup',
]

function stages(failure?: keyof PackagingStages) {
  const observed: string[] = []
  const stage = (name: keyof PackagingStages) =>
    vi.fn(async () => {
      observed.push(name)
      if (failure === name) throw new Error(`${name} failed`)
    })
  const pipeline: PackagingStages = {
    prepare: stage('prepare'),
    packageApp: stage('packageApp'),
    verifyApp: stage('verifyApp'),
    createArtifact: stage('createArtifact'),
    stopApps: stage('stopApps'),
    installApp: stage('installApp'),
    verifyInstallation: stage('verifyInstallation'),
    cleanup: stage('cleanup'),
  }
  return { observed, pipeline }
}

function builderAttempt(
  options: {
    status?: number | null
    signal?: NodeJS.Signals
    stdout?: string
    stderr?: string
    error?: Error
  } = {},
): void {
  vi.mocked(spawn).mockImplementationOnce(() => {
    const child = new ChildProcess()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    child.stdout = stdout
    child.stderr = stderr
    queueMicrotask(() => {
      stdout.end(options.stdout ?? '')
      stderr.end(options.stderr ?? '')
      if (options.error) child.emit('error', options.error)
      child.emit('close', options.status === undefined ? 0 : options.status, options.signal ?? null)
    })
    return child
  })
}

const cacheDirectory = String.raw`C:\Users\builder\AppData\Local\electron-builder\Cache\nsis-resources-3.4.1\nsis-resources-3.4.1-test`
const extractionFrame = String.raw`    at extractArchive (C:\workspace\cohort\node_modules\app-builder-lib\src\util\electronGet.ts:249:5)`
const cacheRenameError = (code = 'EPERM'): string =>
  `${code}: operation not permitted, rename '${cacheDirectory}.tmp' -> '${cacheDirectory}'\n${extractionFrame}`

describe('electron-builder cache recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(spawn).mockReset()
    vi.mocked(platform).mockReturnValue('win32')
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('streams builder output and preserves the command and working directory', async () => {
    builderAttempt({ stdout: 'building\n', stderr: 'warning\n' })
    await runBuilder('node', ['builder.js'], { cwd: 'project' })
    expect(spawn).toHaveBeenCalledExactlyOnceWith('node', ['builder.js'], {
      cwd: 'project',
      stdio: ['inherit', 'pipe', 'pipe'],
    })
    expect(process.stdout.write).toHaveBeenCalledWith('building\n')
    expect(process.stderr.write).toHaveBeenCalledWith('warning\n')
    expect(delay).not.toHaveBeenCalled()
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])(
    'retries a transient Windows %s cache rename and succeeds',
    async (code) => {
      builderAttempt({ status: 1, stderr: cacheRenameError(code) })
      builderAttempt()
      await runBuilder('node', ['builder.js'])
      expect(spawn).toHaveBeenCalledTimes(2)
      expect(delay).toHaveBeenCalledExactlyOnceWith(1000)
    },
  )

  it('recognizes errors on stdout and waits longer before the last attempt', async () => {
    builderAttempt({ status: 1, stdout: cacheRenameError() })
    builderAttempt({ status: 1, stdout: cacheRenameError() })
    builderAttempt()
    await runBuilder('node', ['builder.js'])
    expect(spawn).toHaveBeenCalledTimes(3)
    expect(delay).toHaveBeenNthCalledWith(1, 1000)
    expect(delay).toHaveBeenNthCalledWith(2, 2000)
  })

  it('fails after three attempts without retrying indefinitely', async () => {
    for (let attempt = 0; attempt < 3; attempt++)
      builderAttempt({ status: 1, stderr: cacheRenameError() })
    await expect(runBuilder('node', ['builder.js'])).rejects.toThrow('failed (1)')
    expect(spawn).toHaveBeenCalledTimes(3)
    expect(delay).toHaveBeenCalledTimes(2)
  })

  it.each([
    'NSIS script compilation failed',
    cacheRenameError('EIO'),
    cacheRenameError().replace(extractionFrame, ''),
    cacheRenameError().replace(`${cacheDirectory}.tmp`, `${cacheDirectory}.other`),
    cacheRenameError().replace(`-> '${cacheDirectory}'`, `-> '${cacheDirectory}-other'`),
  ])('does not retry unrelated builder failures: %s', async (stderr) => {
    builderAttempt({ status: 1, stderr })
    await expect(runBuilder('node', ['builder.js'])).rejects.toThrow('failed (1)')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it.each(['darwin', 'linux'] as const)('does not retry cache failures on %s', async (host) => {
    vi.mocked(platform).mockReturnValue(host)
    builderAttempt({ status: 1, stderr: cacheRenameError() })
    await expect(runBuilder('node', ['builder.js'])).rejects.toThrow('failed (1)')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('does not retry a terminated builder', async () => {
    builderAttempt({ status: null, signal: 'SIGTERM', stderr: cacheRenameError() })
    await expect(runBuilder('node', ['builder.js'])).rejects.toThrow('failed (SIGTERM)')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('preserves process startup errors without retrying', async () => {
    const error = new Error('spawn ENOENT')
    builderAttempt({ error })
    await expect(runBuilder('node', ['builder.js'])).rejects.toBe(error)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })
})

describe('shared desktop packaging pipeline', () => {
  it('verifies a new release before stopping or replacing old apps and cleans only after installation checks', async () => {
    const f = stages()
    await runPackagingStages(f.pipeline, true)
    expect(f.observed).toEqual(order)
  })

  it.each(order)('stops immediately when %s fails', async (failure) => {
    const f = stages(failure)
    await expect(runPackagingStages(f.pipeline, true)).rejects.toThrow(`${failure} failed`)
    expect(f.observed).toEqual(order.slice(0, order.indexOf(failure) + 1))
  })

  it('shares build and release cleanup stages without changing installed apps in package-only mode', async () => {
    const f = stages()
    await runPackagingStages(f.pipeline, false)
    expect(f.observed).toEqual(
      order.filter((name) => !['installApp', 'verifyInstallation'].includes(name)),
    )
  })

  it('passes extraMetadata.version to electron-builder only when versionOverride is provided', () => {
    const base = builderArguments({
      cliPath: 'builder.js',
      args: ['--win', '--dir'],
      arch: 'x64',
      root: 'repo',
      output: 'out',
    })
    expect(base.some((arg) => arg.startsWith('--config.extraMetadata.version='))).toBe(false)

    const overridden = builderArguments({
      cliPath: 'builder.js',
      args: ['--mac', '--dir'],
      arch: 'arm64',
      root: 'repo',
      output: 'out',
      versionOverride: '0.2.0-feat-ci.202612071530.g7dac11',
    })
    expect(overridden).toContain(
      '--config.extraMetadata.version=0.2.0-feat-ci.202612071530.g7dac11',
    )
  })
})
