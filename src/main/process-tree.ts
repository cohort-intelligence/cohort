import { execFile, type ChildProcess } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

type WindowsLifetime = { startedAt: number; exitedAt?: number }

const execute = promisify(execFile)
const windowsLifetimes = new WeakMap<ChildProcess, WindowsLifetime>()
const WINDOWS_CLOCK_MARGIN_MS = 100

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
  // Children retain the parent PID after exit. Allow for coarse Windows creation timestamps,
  // then hold each matching process handle while taskkill uses its PID.
  const script = `$ErrorActionPreference = 'Stop'
$start = [DateTimeOffset]::FromUnixTimeMilliseconds(${startedAt - WINDOWS_CLOCK_MARGIN_MS}).UtcDateTime
$end = [DateTimeOffset]::FromUnixTimeMilliseconds(${ownedUntil + WINDOWS_CLOCK_MARGIN_MS}).UtcDateTime
$taskkill = Join-Path $env:SystemRoot 'System32\\taskkill.exe'
$failures = @()
foreach ($child in @(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${pid}' -Property ProcessId)) {
  $target = $null
  try {
    $target = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
    if ($null -eq $target) { continue }
    $null = $target.Handle
    $created = $target.StartTime.ToUniversalTime()
    if ($created -lt $start -or $created -gt $end) { continue }
    $filter = 'ParentProcessId = ${pid} AND ProcessId = ' + $child.ProcessId
    if (-not (Get-CimInstance Win32_Process -Filter $filter -Property ProcessId)) { continue }
    # Captured native stderr can stop taskkill early in Windows PowerShell 5.1.
    & {
      $ErrorActionPreference = 'Continue'
      & $taskkill /PID $child.ProcessId /T /F | Out-Null
    }
    if ($LASTEXITCODE -ne 0) { throw ('taskkill exited with code ' + $LASTEXITCODE) }
  } catch {
    $detail = $_.Exception.Message
    try { if ($null -ne $target -and $target.HasExited) { continue } } catch {}
    $failures += ('Cannot stop process ' + $child.ProcessId + ': ' + $detail)
  } finally {
    if ($null -ne $target) { $target.Dispose() }
  }
}
if ($failures.Count -ne 0) { throw ($failures -join '; ') }`
  try {
    await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 64 * 1024,
    })
  } catch (error) {
    const detail =
      error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : ''
    throw new Error(
      `Windows descendant cleanup failed. ${detail || 'Check Windows PowerShell and WMI.'}`,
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
