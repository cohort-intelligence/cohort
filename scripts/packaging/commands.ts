import {
  execFileSync,
  spawn,
  spawnSync,
  type SpawnOptions,
  type SpawnSyncOptions,
} from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { platform } from 'node:os'
import { join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function run(command: string, args: string[], options: SpawnSyncOptions = {}): void {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed (${result.signal ?? result.status}).`)
}

export async function runBuilder(
  command: string,
  args: string[],
  options: Pick<SpawnOptions, 'cwd' | 'env'> = {},
): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const child = spawn(command, args, { ...options, stdio: ['inherit', 'pipe', 'pipe'] })
    let output = ''
    for (const [source, destination] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      source.setEncoding('utf8')
      source.on('data', (text: string) => {
        output = (output + text).slice(-64 * 1024)
        destination.write(text)
      })
    }
    const { status, signal } = await new Promise<{
      status: number | null
      signal: NodeJS.Signals | null
    }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (status: number | null, signal: NodeJS.Signals | null) =>
        resolve({ status, signal }),
      )
    })
    if (status === 0) return
    const [, source, destination] =
      output.match(
        /\b(?:EPERM|EACCES|EBUSY):[^\r\n]*,\s*rename '([^'\r\n]+)\.tmp' -> '([^'\r\n]+)'/,
      ) ?? []
    if (
      platform() !== 'win32' ||
      status === null ||
      signal ||
      attempt === 3 ||
      !source ||
      !destination ||
      win32.normalize(source).toLowerCase() !== win32.normalize(destination).toLowerCase() ||
      !/\bat extractArchive \([^\r\n]*[\\/]app-builder-lib[\\/][^\r\n]*[\\/]electronGet\.[cm]?[jt]s:\d+:\d+\)/.test(
        output,
      )
    )
      throw new Error(`${command} ${args.join(' ')} failed (${signal ?? status}).`)
    console.warn(
      `[packaging] electron-builder cache rename was blocked; retrying in ${attempt}s (${attempt + 1}/3).`,
    )
    await delay(attempt * 1000)
  }
}

export function capture(
  command: string,
  args: string[],
  environment: NodeJS.ProcessEnv = {},
): string {
  return execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...environment },
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  }).trim()
}

export function powershell(script: string, environment: NodeJS.ProcessEnv = {}): string {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot) throw new Error('SystemRoot is required to find Windows PowerShell.')
  return capture(
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; ${script}`,
    ],
    environment,
  )
}

export async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}
