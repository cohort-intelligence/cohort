import { execFile, type ChildProcess } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

type WindowsLifetime = { startedAt: number; exitedAt?: number }

const execute = promisify(execFile)
const windowsLifetimes = new WeakMap<ChildProcess, WindowsLifetime>()
const WINDOWS_CLOCK_MARGIN_MS = 100
const WINDOWS_CLEANUP_TIMEOUT_MS = 30_000

export function trackProcessTree(child: ChildProcess): void {
  if (process.platform !== 'win32' || windowsLifetimes.has(child)) return
  const lifetime: WindowsLifetime = { startedAt: Date.now() }
  windowsLifetimes.set(child, lifetime)
  child.once('exit', () => {
    lifetime.exitedAt = Date.now()
  })
}

async function terminateWindowsDescendants(
  pid: number,
  startedAt: number,
  ownedUntil: number,
): Promise<void> {
  if (
    !Number.isInteger(pid) ||
    pid <= 0 ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(ownedUntil)
  )
    throw new Error('Cannot stop Windows descendants: Invalid process identity or lifetime.')
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT
  if (!root) throw new Error('Cannot stop Windows descendants: SystemRoot is unavailable.')
  const powershell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Children retain the parent PID after exit. Use .NET WMI/Process APIs directly to avoid
  // loading PowerShell CimCmdlets/Management modules on busy Windows hosts, allow for coarse
  // creation timestamps, and hold each matching process handle while taskkill uses its PID.
  const script = `$ErrorActionPreference = 'Stop'
$start = [DateTimeOffset]::FromUnixTimeMilliseconds(${startedAt - WINDOWS_CLOCK_MARGIN_MS}).UtcDateTime
$end = [DateTimeOffset]::FromUnixTimeMilliseconds(${ownedUntil + WINDOWS_CLOCK_MARGIN_MS}).UtcDateTime
$taskkill = [System.IO.Path]::Combine($env:SystemRoot, 'System32', 'taskkill.exe')
$failures = [System.Collections.Generic.List[string]]::new()
$searcher = [System.Management.ManagementObjectSearcher]::new('SELECT ProcessId FROM Win32_Process WHERE ParentProcessId = ${pid}')
$childPids = [System.Collections.Generic.List[int]]::new()
try {
  $results = $searcher.Get()
  try {
    foreach ($item in $results) {
      try { $childPids.Add([int]$item['ProcessId']) } finally { $item.Dispose() }
    }
  } finally {
    $results.Dispose()
  }
} finally {
  $searcher.Dispose()
}
foreach ($childPid in $childPids) {
  $target = $null
  $proc = $null
  try {
    try {
      $target = [System.Diagnostics.Process]::GetProcessById($childPid)
    } catch [System.ArgumentException] {
      continue
    }
    $null = $target.Handle
    $created = $target.StartTime.ToUniversalTime()
    if ($created -lt $start -or $created -gt $end) { continue }
    $proc = [System.Management.ManagementObject]::new("Win32_Process.Handle='$childPid'")
    $proc.Get()
    if ([int64]$proc['ParentProcessId'] -ne ${pid}) { continue }
    # Captured native stderr can stop taskkill early in Windows PowerShell 5.1.
    & {
      $ErrorActionPreference = 'Continue'
      & $taskkill /PID $childPid /T /F > $null
    }
    if ($LASTEXITCODE -ne 0) { throw ('taskkill exited with code ' + $LASTEXITCODE) }
  } catch {
    $detail = $_.Exception.Message
    try { if ($null -ne $target -and $target.HasExited) { continue } } catch {}
    $failures.Add('Cannot stop process ' + $childPid + ': ' + $detail)
  } finally {
    if ($null -ne $proc) { $proc.Dispose() }
    if ($null -ne $target) { $target.Dispose() }
  }
}
if ($failures.Count -ne 0) { throw ($failures -join '; ') }`
  try {
    await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: WINDOWS_CLEANUP_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    })
  } catch (error) {
    const detail =
      error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : ''
    const timedOut = Boolean(
      error && typeof error === 'object' && 'killed' in error && error.killed === true,
    )
    throw new Error(
      `Windows descendant cleanup failed. ${
        detail ||
        (timedOut
          ? 'Timed out waiting for Windows PowerShell and WMI.'
          : 'Check Windows PowerShell and WMI.')
      }`,
      { cause: error },
    )
  }
}

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return
  if (process.platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        await execute('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
        })
        return
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null) throw error
      }
    }
    const lifetime = windowsLifetimes.get(child)
    if (lifetime)
      await terminateWindowsDescendants(
        child.pid,
        lifetime.startedAt,
        lifetime.exitedAt ?? Date.now(),
      )
  } else {
    try {
      // Descendants can retain output pipes after the process-group leader exits.
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (
        !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')
      )
        throw error
    }
  }
}
