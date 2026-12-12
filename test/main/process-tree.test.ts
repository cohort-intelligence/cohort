import { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { terminateProcessTree, trackProcessTree } from '../../src/main/process-tree'

const execute = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) }
})

const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

function childProcess(pid = 42) {
  return Object.assign(new ChildProcess(), { pid })
}

function exit(child: ChildProcess, code: number | null = 0, signal: NodeJS.Signals | null = null) {
  Object.assign(child, { exitCode: code, signalCode: signal })
  child.emit('exit', code, signal)
}

describe('Windows process tree termination', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    execute.mockResolvedValue({ stdout: '', stderr: '' })
  })

  afterEach(() => {
    execute.mockReset()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('does not look for orphans after taskkill stops a tracked process tree', async () => {
    const child = childProcess()
    trackProcessTree(child)
    execute.mockImplementationOnce(async () => exit(child))

    await terminateProcessTree(child)

    expect(execute).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledWith('taskkill.exe', ['/PID', '42', '/T', '/F'], {
      windowsHide: true,
    })
  })

  it('looks up orphaned descendants with clock tolerance around the tracked lifetime', async () => {
    const child = childProcess()
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    trackProcessTree(child)
    now.mockReturnValue(2000)
    exit(child)
    now.mockReturnValue(3000)

    await terminateProcessTree(child)

    expect(execute).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledWith(
      powershell,
      expect.arrayContaining([
        expect.stringContaining(
          "ManagementObjectSearcher]::new('SELECT ProcessId FROM Win32_Process WHERE ParentProcessId = 42')",
        ),
        expect.stringContaining('Win32_Process.Handle='),
        expect.stringContaining('FromUnixTimeMilliseconds(900)'),
        expect.stringContaining('FromUnixTimeMilliseconds(2100)'),
      ]),
      expect.objectContaining({ windowsHide: true, timeout: 30_000 }),
    )
  })

  it('falls back if the tracked parent exits while taskkill fails', async () => {
    const child = childProcess()
    trackProcessTree(child)
    execute.mockImplementationOnce(async () => {
      exit(child, null, 'SIGTERM')
      throw new Error('Process was not found.')
    })

    await terminateProcessTree(child)

    expect(execute.mock.calls.map(([file]) => file)).toEqual(['taskkill.exe', powershell])
  })

  it('propagates the taskkill failure if the tracked parent is still running', async () => {
    const child = childProcess()
    trackProcessTree(child)
    const failure = new Error('Access is denied.')
    execute.mockRejectedValueOnce(failure)

    await expect(terminateProcessTree(child)).rejects.toBe(failure)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('does not look for orphans when an untracked parent exits', async () => {
    const child = childProcess()
    execute.mockImplementationOnce(async () => {
      exit(child)
      throw new Error('Process was not found.')
    })

    await terminateProcessTree(child)
    await terminateProcessTree(child)

    expect(execute.mock.calls.map(([file]) => file)).toEqual(['taskkill.exe'])
  })

  it('reports a Windows process lookup failure and preserves its cause', async () => {
    const child = childProcess()
    trackProcessTree(child)
    exit(child)
    const failure = Object.assign(new Error('PowerShell exited with code 1'), {
      stderr: 'Get-CimInstance: Access is denied.',
    })
    execute.mockRejectedValueOnce(failure)

    await expect(terminateProcessTree(child)).rejects.toMatchObject({
      message: expect.stringContaining('Get-CimInstance: Access is denied.'),
      cause: failure,
    })
  })

  it('reports a timeout distinctly when PowerShell cleanup is killed without stderr', async () => {
    const child = childProcess()
    trackProcessTree(child)
    exit(child)
    const failure = Object.assign(new Error('Command timed out'), {
      killed: true,
      signal: 'SIGTERM',
      stderr: '',
    })
    execute.mockRejectedValueOnce(failure)

    await expect(terminateProcessTree(child)).rejects.toMatchObject({
      message: expect.stringContaining('Timed out waiting for Windows PowerShell and WMI.'),
      cause: failure,
    })
  })

  it.each([
    [1.5, 1000, 2000],
    [42, NaN, 2000],
    [42, 1000, Infinity],
  ])(
    'rejects invalid process identity or lifetime before launching PowerShell',
    async (pid, start, end) => {
      const child = childProcess(pid)
      const now = vi.spyOn(Date, 'now').mockReturnValueOnce(start)
      trackProcessTree(child)
      now.mockReturnValueOnce(end)
      exit(child)

      await expect(terminateProcessTree(child)).rejects.toThrow(
        'Invalid process identity or lifetime',
      )
      expect(execute).not.toHaveBeenCalled()
    },
  )
})
