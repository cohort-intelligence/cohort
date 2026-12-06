import { spawnSync } from 'node:child_process'
import { posix, win32 } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { BRAND } from '../../src/shared/brand'
import { capture, powershell } from './commands'
import type { PackagePlatform } from './releases'

const processSchema = z.object({
  pid: z.number().int().positive(),
  ppid: z.number().int().nonnegative(),
  executable: z.string().min(1),
})
export type ApplicationProcess = z.infer<typeof processSchema>
interface ProcessControls {
  list(): ApplicationProcess[]
  close(processes: ApplicationProcess[]): void
  signal(pid: number, signal: NodeJS.Signals): void
  delay(): Promise<void>
}

export function parseMacProcesses(output: string): ApplicationProcess[] {
  return output
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
      if (!match) throw new Error(`Unrecognized process listing: ${line}`)
      return processSchema.parse({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        executable: match[3],
      })
    })
}

export function applicationProcesses(
  processes: ApplicationProcess[],
  roots: string[],
  platform: PackagePlatform,
): ApplicationProcess[] {
  const paths = platform === 'darwin' ? posix : win32
  const normalize = (path: string) =>
    platform === 'darwin' ? paths.resolve(path) : paths.resolve(path).toLowerCase()
  const normalizedRoots = roots.map((root) => `${normalize(root)}${paths.sep}`)
  const ids = new Set(
    processes
      .filter((item) => normalizedRoots.some((root) => normalize(item.executable).startsWith(root)))
      .map((item) => item.pid),
  )
  let size
  do {
    size = ids.size
    for (const item of processes) if (ids.has(item.ppid)) ids.add(item.pid)
  } while (ids.size !== size)
  return processes.filter((item) => ids.has(item.pid))
}

function listProcesses(platform: PackagePlatform): ApplicationProcess[] {
  if (platform === 'darwin')
    return parseMacProcesses(capture('/bin/ps', ['-axww', '-o', 'pid=,ppid=,comm=']))
  return z.array(processSchema).parse(
    JSON.parse(
      powershell(`
        $processes = @(Get-CimInstance -ClassName Win32_Process |
          Where-Object { $_.ExecutablePath } |
          ForEach-Object { @{
            pid = [int]$_.ProcessId
            ppid = [int]$_.ParentProcessId
            executable = [string]$_.ExecutablePath
          } })
        ConvertTo-Json -InputObject @($processes) -Compress
      `),
    ),
  )
}

function requestClose(
  processes: ApplicationProcess[],
  roots: string[],
  platform: PackagePlatform,
): void {
  if (platform === 'darwin') {
    for (const root of roots) {
      const executable = posix.join(root, 'Contents', 'MacOS', BRAND.displayName)
      if (!processes.some((item) => item.executable === executable)) continue
      const result = spawnSync(
        '/usr/bin/osascript',
        [
          '-e',
          'on run argv',
          '-e',
          'tell application (item 1 of argv) to quit',
          '-e',
          'end run',
          root,
        ],
        { encoding: 'utf8', timeout: 5_000 },
      )
      if (result.error || result.status !== 0)
        console.warn(
          `${BRAND.displayName} did not accept a normal quit request: ${result.error?.message ?? result.stderr}`,
        )
    }
  } else {
    powershell(
      `
      foreach ($processId in ($env:COHORT_PACKAGING_PIDS | ConvertFrom-Json)) {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) { $null = $process.CloseMainWindow() }
      }
      `,
      { COHORT_PACKAGING_PIDS: JSON.stringify(processes.map((item) => item.pid)) },
    )
  }
}

export async function stopApplications(
  roots: string[],
  platform: PackagePlatform,
  controls: ProcessControls = {
    list: () => listProcesses(platform),
    close: (processes: ApplicationProcess[]) => requestClose(processes, roots, platform),
    signal: (pid: number, signal: NodeJS.Signals) => process.kill(pid, signal),
    delay: () => setTimeout(250),
  },
): Promise<void> {
  if (!roots.length) return
  const initial = controls.list()
  const selected = applicationProcesses(initial, roots, platform)
  if (!selected.length) return
  if (selected.some((item) => item.pid === process.pid))
    throw new Error(
      `Run packaging from a separate terminal; it cannot stop its own parent ${BRAND.displayName}.`,
    )
  console.log(
    `Closing ${BRAND.displayName} processes: ${selected.map((item) => item.pid).join(', ')}`,
  )
  controls.close(selected)
  const tracked = new Map(selected.map((item) => [item.pid, item]))
  const remaining = (): ApplicationProcess[] => {
    const current = controls.list()
    for (const item of applicationProcesses(current, roots, platform)) tracked.set(item.pid, item)
    return current.filter((item) => {
      const previous = tracked.get(item.pid)
      return previous?.executable === item.executable
    })
  }
  const wait = async (attempts: number): Promise<ApplicationProcess[]> => {
    for (let index = 0; index < attempts; index++) {
      const active = remaining()
      if (!active.length) return []
      await controls.delay()
    }
    return remaining()
  }
  let active = await wait(40)
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!active.length) return
    console.warn(
      `Stopping ${BRAND.displayName} PIDs ${active.map((item) => item.pid).join(', ')} with ${signal}; active work may be interrupted.`,
    )
    for (const item of active) {
      if (!remaining().some((current) => current.pid === item.pid)) continue
      try {
        controls.signal(item.pid, signal)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
      }
    }
    active = await wait(12)
  }
  if (active.length)
    throw new Error(
      `${BRAND.displayName} did not stop; installation was not changed. PIDs: ${active.map((item) => item.pid).join(', ')}`,
    )
}
