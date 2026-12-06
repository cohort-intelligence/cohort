import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { capture } from '../../../scripts/packaging/commands'
import {
  applicationProcesses,
  parseMacProcesses,
  stopApplications,
} from '../../../scripts/packaging/processes'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 0 })) }))
vi.mock('../../../scripts/packaging/commands', () => ({
  capture: vi.fn(),
  powershell: vi.fn(),
}))

afterEach(() => vi.restoreAllMocks())

describe('path-scoped Cohort process selection', () => {
  it('parses macOS executable paths containing spaces', () => {
    expect(
      parseMacProcesses('  123 1 /Applications/Cohort old.app/Contents/MacOS/Cohort\n'),
    ).toEqual([
      { pid: 123, ppid: 1, executable: '/Applications/Cohort old.app/Contents/MacOS/Cohort' },
    ])
    expect(() => parseMacProcesses('unrecognized output')).toThrow('Unrecognized process listing')
  })

  it('selects exact app directories and their descendants without matching sibling or foreign apps', () => {
    const processes = [
      { pid: 101, ppid: 1, executable: '/Applications/Cohort.app/Contents/MacOS/Cohort' },
      { pid: 102, ppid: 101, executable: '/usr/local/bin/node' },
      { pid: 103, ppid: 102, executable: '/usr/bin/git' },
      { pid: 104, ppid: 1, executable: '/Applications/Cohort.app-other/Cohort' },
      { pid: 105, ppid: 1, executable: '/Applications/Other.app/Contents/MacOS/Cohort' },
    ]
    expect(applicationProcesses(processes, ['/Applications/Cohort.app'], 'darwin')).toEqual(
      processes.slice(0, 3),
    )
  })

  it('uses Windows path boundaries and case-insensitive matching', () => {
    const processes = [
      { pid: 101, ppid: 1, executable: 'C:\\Users\\me\\Programs\\COHORT\\Cohort.exe' },
      { pid: 102, ppid: 101, executable: 'C:\\Program Files\\nodejs\\node.exe' },
      { pid: 103, ppid: 1, executable: 'C:\\Users\\me\\Programs\\Cohort-other\\Cohort.exe' },
    ]
    expect(applicationProcesses(processes, ['c:\\users\\me\\programs\\Cohort'], 'win-x64')).toEqual(
      processes.slice(0, 2),
    )
  })
})

describe('stopping previous versions', () => {
  const app = { pid: 101, ppid: 1, executable: '/Applications/Cohort.app/Contents/MacOS/Cohort' }
  const roots = ['/Applications/Cohort.app']

  it('requests a normal macOS quit by the Cohort bundle path', async () => {
    vi.mocked(spawnSync).mockClear()
    vi.mocked(capture).mockReset()
    vi.mocked(capture).mockReturnValueOnce(`101 1 ${app.executable}\n`).mockReturnValue('')
    await stopApplications(roots, 'darwin')
    expect(spawnSync).toHaveBeenCalledOnce()
    expect(vi.mocked(spawnSync).mock.calls[0]![1]).toContain(roots[0])
  })

  it('requests a normal quit before considering process signals', async () => {
    let processes = [app]
    const signal = vi.fn(() => true)
    await stopApplications(roots, 'darwin', {
      list: () => processes,
      close: () => {
        processes = []
      },
      signal,
      delay: async () => {},
    })
    expect(signal).not.toHaveBeenCalled()
  })

  it('stops a remaining child by PID after its parent exits without touching other apps', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const child = { pid: 102, ppid: app.pid, executable: '/usr/local/bin/node' }
    const foreign = { pid: 103, ppid: 1, executable: '/Applications/Other.app/Cohort' }
    let processes = [app, child, foreign]
    const signal = vi.fn((pid: number) => {
      processes = processes.filter((item) => item.pid !== pid)
      return true
    })
    await stopApplications(roots, 'darwin', {
      list: () => processes,
      close: () => {
        processes = [{ ...child, ppid: 1 }, foreign]
      },
      signal,
      delay: async () => {},
    })
    expect(signal).toHaveBeenCalledWith(child.pid, 'SIGTERM')
    expect(processes).toEqual([foreign])
  })

  it('does not signal a PID reused by another executable', async () => {
    let processes = [app]
    const signal = vi.fn(() => true)
    await stopApplications(roots, 'darwin', {
      list: () => processes,
      close: () => {
        processes = [{ ...app, executable: '/Applications/Other.app/Cohort' }]
      },
      signal,
      delay: async () => {},
    })
    expect(signal).not.toHaveBeenCalled()
  })

  it('refuses to terminate the packaging process through its parent app', async () => {
    await expect(
      stopApplications(roots, 'darwin', {
        list: () => [app, { pid: process.pid, ppid: app.pid, executable: '/usr/bin/node' }],
        close: vi.fn(),
        signal: vi.fn(() => true),
        delay: async () => {},
      }),
    ).rejects.toThrow('separate terminal')
  })

  it('fails before installation when a verified process cannot be stopped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const signal = vi.fn(() => true)
    await expect(
      stopApplications(roots, 'darwin', {
        list: () => [app],
        close: vi.fn(),
        signal,
        delay: async () => {},
      }),
    ).rejects.toThrow('Cohort did not stop; installation was not changed')
    expect(signal.mock.calls).toEqual([
      [app.pid, 'SIGTERM'],
      [app.pid, 'SIGKILL'],
    ])
  })
})
