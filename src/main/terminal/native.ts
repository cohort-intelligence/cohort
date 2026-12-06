import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { IPty } from 'node-pty'
import type { TerminalSize } from '../../shared/terminal'
import { runtimeEnvironment } from '../agents/runtime/environment'
import { hasErrorCode } from '../projects/project-files'

const execute = promisify(execFile)

export interface TerminalProcess {
  pid: number
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void }
  write(data: string): void
  resize(columns: number, rows: number): void
  pause(): void
  resume(): void
  stop(): Promise<void>
}

export interface TerminalLaunch {
  process: TerminalProcess
  shell: string
}

export type TerminalFactory = (directory: string, size: TerminalSize) => Promise<TerminalLaunch>

export function terminalEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(runtimeEnvironment()).filter(
      ([key]) => !/^(ELECTRON_|COHORT_|NODE_CHANNEL_FD$|NODE_UNIQUE_ID$)/i.test(key),
    ),
  )
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch (error) {
    if (
      hasErrorCode(error, 'ENOENT') ||
      hasErrorCode(error, 'ENOTDIR') ||
      hasErrorCode(error, 'EACCES') ||
      hasErrorCode(error, 'EPERM')
    )
      return false
    throw error
  }
}

export async function terminalShell(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): Promise<{ file: string; args: string[] }> {
  if (platform === 'win32') {
    const path = Object.entries(environment).find(([key]) => key.toLowerCase() === 'path')?.[1]
    for (const directory of (path ?? '').split(delimiter)) {
      const clean = directory.replace(/^"|"$/g, '')
      if (!isAbsolute(clean)) continue
      const candidate = join(clean, 'pwsh.exe')
      if (await executable(candidate)) return { file: candidate, args: ['-NoLogo'] }
    }
    const root = environment.SystemRoot ?? environment.SYSTEMROOT
    if (!root) throw new Error('Windows SystemRoot is unavailable. A terminal cannot start.')
    const file = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (!(await executable(file))) throw new Error('Install PowerShell to use Terminal.')
    return { file, args: ['-NoLogo'] }
  }
  const file = environment.SHELL || '/bin/zsh'
  if (!isAbsolute(file) || !(await executable(file)))
    throw new Error('Your login shell is not an executable absolute path. Check SHELL.')
  return { file, args: ['-l'] }
}

async function stopWindowsTree(pid: number, environment: NodeJS.ProcessEnv): Promise<void> {
  const root = environment.SystemRoot ?? environment.SYSTEMROOT
  if (!root) throw new Error('Cannot stop the terminal: Windows SystemRoot is unavailable.')
  const file = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  await execute(
    file,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'
function Stop-OwnedTree([int]$processId) {
  $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $processId")
  foreach ($child in $children) { Stop-OwnedTree ([int]$child.ProcessId) }
  $target = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if ($null -ne $target -and -not $target.HasExited) {
    Stop-Process -Id $processId -Force -ErrorAction Stop
    if (-not $target.WaitForExit(3000)) { throw "Process $processId did not stop." }
  }
}
Stop-OwnedTree ${pid}`,
    ],
    { windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024, env: environment },
  )
}

function nativeProcess(pty: IPty, environment: NodeJS.ProcessEnv): TerminalProcess {
  let exited = false
  let released = false
  const exitListener = pty.onExit(() => {
    exited = true
    exitListener.dispose()
  })
  return {
    pid: pty.pid,
    onData: (listener) => pty.onData(listener),
    onExit: (listener) => pty.onExit(listener),
    write: (data) => pty.write(data),
    resize: (columns, rows) => pty.resize(columns, rows),
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    stop: async () => {
      if (released) return
      if (!exited) {
        if (process.platform === 'win32') {
          await stopWindowsTree(pty.pid, environment)
        } else {
          try {
            process.kill(-pty.pid, 'SIGKILL')
          } catch (error) {
            if (!hasErrorCode(error, 'ESRCH')) throw error
          }
        }
      }
      // Shell exit alone does not release node-pty's ConPTY worker and pipe handles.
      if (process.platform === 'win32' || !exited) pty.kill()
      released = true
    },
  }
}

export const launchTerminal: TerminalFactory = async (directory, size) => {
  const environment = terminalEnvironment()
  const shell = await terminalShell(process.platform, environment)
  const { spawn } = await import('node-pty')
  const pty = spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cols: size.columns,
    rows: size.rows,
    cwd: directory,
    env: { ...environment, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    encoding: 'utf8',
    useConpty: true,
  })
  return { process: nativeProcess(pty, environment), shell: basename(shell.file) }
}
