import { statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { terminalShell } from '../../../src/main/terminal/native'

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  access: vi.fn(),
  stat: vi.fn(),
}))

const directory = join(tmpdir(), 'cohort-terminal-shell')
const windowsApps = join(directory, 'WindowsApps', 'Microsoft.PowerShell')
const powerShell = join(directory, 'PowerShell', '7')
const systemRoot = join(directory, 'Windows')
const builtIn = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(access).mockResolvedValue(undefined)
  vi.mocked(stat).mockResolvedValue(statSync(new URL(import.meta.url)))
})

describe('terminal shell discovery', () => {
  it.each(['EACCES', 'EPERM'])(
    'skips a PowerShell alias that cannot be inspected (%s) and tries the next PATH entry',
    async (code) => {
      vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('Access denied'), { code }))

      await expect(
        terminalShell('win32', { Path: [windowsApps, powerShell].join(delimiter) }),
      ).resolves.toEqual({ file: join(powerShell, 'pwsh.exe'), args: ['-NoLogo'] })
    },
  )

  it.each(['EACCES', 'EPERM'])(
    'uses Windows PowerShell when the PATH candidate is not executable (%s)',
    async (code) => {
      vi.mocked(access).mockRejectedValueOnce(Object.assign(new Error('Access denied'), { code }))

      await expect(
        terminalShell('win32', { PATH: windowsApps, SystemRoot: systemRoot }),
      ).resolves.toEqual({ file: builtIn, args: ['-NoLogo'] })
    },
  )

  it('reports an error when the built-in shell is also inaccessible', async () => {
    vi.mocked(access).mockRejectedValue(
      Object.assign(new Error('Access denied'), { code: 'EACCES' }),
    )

    await expect(
      terminalShell('win32', { PATH: windowsApps, SystemRoot: systemRoot }),
    ).rejects.toThrow('Install PowerShell to use Terminal.')
  })

  it('does not replace an inaccessible configured login shell', async () => {
    vi.mocked(access).mockRejectedValueOnce(
      Object.assign(new Error('Access denied'), { code: 'EACCES' }),
    )

    await expect(terminalShell('darwin', { SHELL: join(directory, 'zsh') })).rejects.toThrow(
      'Your login shell is not an executable absolute path.',
    )
  })

  it('does not hide unexpected filesystem errors while searching PATH', async () => {
    const failure = Object.assign(new Error('I/O failure'), { code: 'EIO' })
    vi.mocked(stat).mockRejectedValueOnce(failure)

    await expect(
      terminalShell('win32', { PATH: windowsApps, SystemRoot: systemRoot }),
    ).rejects.toBe(failure)
  })
})
