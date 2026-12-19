import { beforeEach, expect, it, vi } from 'vitest'
import { runDesktopPackaging } from '../../../scripts/package-desktop'
import { packageDesktop } from '../../../scripts/packaging/pipeline'

vi.mock('../../../scripts/packaging/pipeline', () => ({ packageDesktop: vi.fn() }))

const windows = { platform: 'win32', arch: 'x64' } as const
const mac = { platform: 'darwin', arch: 'arm64' } as const
const preview = '0.2.0-feat-ci.202612071530.g7dac11'

beforeEach(() => {
  vi.clearAllMocks()
})

it.each([
  { platform: 'win-x64', host: windows, args: [], expected: { install: false } },
  {
    platform: 'darwin',
    host: mac,
    args: ['--version', preview],
    expected: { install: false, versionOverride: preview },
  },
  { platform: 'win-x64', host: windows, args: ['--install'], expected: { install: true } },
  { platform: 'darwin', host: mac, args: ['--install'], expected: { install: true } },
])(
  'passes packaging options for $platform with $args',
  async ({ platform, host, args, expected }) => {
    await runDesktopPackaging(['--platform', platform, ...args], host)
    expect(packageDesktop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ platform, ...expected }),
    )
  },
)

it('rejects the removed --no-install option before packaging', async () => {
  await expect(
    runDesktopPackaging(['--platform', 'win-x64', '--no-install'], windows),
  ).rejects.toThrow("Unknown option '--no-install'")
  expect(packageDesktop).not.toHaveBeenCalled()
})
