import { statSync, type Stats } from 'node:fs'
import { chmod, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareTerminalNative } from '../../scripts/terminal-native'

vi.mock('node:fs/promises', () => ({ chmod: vi.fn(), stat: vi.fn() }))

const directory = join('node_modules', 'node-pty')
const missing = Object.assign(new Error('Missing helper'), { code: 'ENOENT' })

function file(mode: number): Stats {
  const info = statSync(new URL(import.meta.url))
  info.mode = 0o100000 | mode
  return info
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(stat).mockRejectedValue(missing)
  vi.mocked(chmod).mockResolvedValue(undefined)
})

describe('macOS terminal native preparation', () => {
  it.each(['arm64', 'x64'])(
    'repairs the %s prebuilt spawn helper before packaging',
    async (arch) => {
      vi.mocked(stat).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      vi.mocked(stat).mockResolvedValueOnce(file(0o644))

      await prepareTerminalNative(directory, 'darwin', arch)

      expect(chmod).toHaveBeenCalledExactlyOnceWith(
        join(directory, 'prebuilds', `darwin-${arch}`, 'spawn-helper'),
        0o755,
      )
    },
  )

  it('repairs helpers from local release and debug builds too', async () => {
    vi.mocked(stat).mockResolvedValueOnce(file(0o644)).mockResolvedValueOnce(file(0o640))

    await prepareTerminalNative(directory, 'darwin', 'arm64')

    expect(chmod).toHaveBeenCalledTimes(2)
    expect(chmod).toHaveBeenNthCalledWith(
      1,
      join(directory, 'build', 'Release', 'spawn-helper'),
      0o755,
    )
    expect(chmod).toHaveBeenNthCalledWith(
      2,
      join(directory, 'build', 'Debug', 'spawn-helper'),
      0o751,
    )
  })

  it('does not rewrite executable helpers', async () => {
    vi.mocked(stat).mockResolvedValue(file(0o755))

    await prepareTerminalNative(directory, 'darwin', 'arm64')

    expect(chmod).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux'] as const)('leaves %s dependencies unchanged', async (platform) => {
    await prepareTerminalNative(directory, platform, 'x64')

    expect(stat).not.toHaveBeenCalled()
    expect(chmod).not.toHaveBeenCalled()
  })

  it('does not hide filesystem errors', async () => {
    const failure = Object.assign(new Error('Access denied'), { code: 'EACCES' })
    vi.mocked(stat).mockRejectedValueOnce(failure)

    await expect(prepareTerminalNative(directory, 'darwin', 'arm64')).rejects.toBe(failure)
  })

  it('fails preparation when helper permissions cannot be repaired', async () => {
    const failure = Object.assign(new Error('Read-only dependency'), { code: 'EROFS' })
    vi.mocked(stat).mockResolvedValueOnce(file(0o644))
    vi.mocked(chmod).mockRejectedValueOnce(failure)

    await expect(prepareTerminalNative(directory, 'darwin', 'arm64')).rejects.toBe(failure)
  })

  it('rejects a directory in place of the helper executable', async () => {
    const info = file(0o755)
    info.mode = 0o40755
    vi.mocked(stat).mockResolvedValueOnce(info)

    await expect(prepareTerminalNative(directory, 'darwin', 'arm64')).rejects.toThrow('not a file')
    expect(chmod).not.toHaveBeenCalled()
  })
})
