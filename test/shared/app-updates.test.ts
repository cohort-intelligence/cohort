import { describe, expect, it } from 'vitest'
import {
  appInfoSchema,
  compareSemver,
  formatDiagnosticsSummary,
  httpsUrlSchema,
  isNewerVersion,
  parseSemver,
  selectPlatformAsset,
  updateStateSchema,
} from '../../src/shared/app-updates'
import { updateAppInfo } from '../support/app-updates'

const preview = '0.0.1-feat-foo.202612131200.gabcdef'

describe('SemVer precedence', () => {
  it('accepts release tags and ignores build metadata', () => {
    expect(parseSemver(`v${preview}+build.01`)).toEqual(parseSemver(preview))
    expect(parseSemver(preview)).toMatchObject({
      prerelease: ['feat-foo', '202612131200', 'gabcdef'],
    })
    expect(compareSemver('v1.2.3+build.1', '1.2.3+build.2')).toBe(0)
    expect(isNewerVersion('v1.2.3+build.1', '1.2.3')).toBe(false)
  })

  it.each([
    ['1.99.99', '2.0.0'],
    ['1.2.99', '1.3.0'],
    ['1.2.9', '1.2.10'],
    ['1.2.3-rc.2', '1.2.3-rc.10'],
    ['1.2.3-rc.10', '1.2.3-rc.beta'],
    ['1.2.3-rc', '1.2.3-rc.1'],
    [preview, '0.0.1'],
  ])('orders %s before %s', (older, newer) => {
    expect(compareSemver(older, newer)).toBe(-1)
    expect(compareSemver(newer, older)).toBe(1)
    expect(isNewerVersion(newer, older)).toBe(true)
  })

  it.each(['1.2', '01.2.3', '1.02.3', '1.2.03', '1.2.3-rc.01', '1.2.3-rc..2', '1.2.3\n'])(
    'rejects %j',
    (version) => {
      expect(parseSemver(version)).toBeNull()
      expect(compareSemver(version, '1.2.3')).toBeNull()
      expect(isNewerVersion(version, '1.2.3')).toBe(false)
      expect(isNewerVersion('1.2.3', version)).toBe(false)
    },
  )
})

function assets(...names: string[]) {
  return names.map((name) => ({
    name,
    url: `${updateAppInfo.releasesUrl}/download/v0.2.0/${name}`,
    size: 1024,
  }))
}

describe('installer recommendation', () => {
  it.each([
    ['win32', 'x64', 'cohort-windows-amd64.exe', '0.2.0-win-x64-Setup.exe'],
    ['darwin', 'arm64', 'cohort_macos_aarch64.dmg', '0.2.0-mac-arm64.zip'],
  ])(
    'prefers the exact lowercase release asset on %s/%s over a compatible fallback',
    (platform, arch, fallback, artifact) => {
      const candidates = assets(fallback, `cohort-${artifact}`)
      expect(selectPlatformAsset(candidates, platform, arch)).toEqual(candidates[1])
      expect(selectPlatformAsset(candidates.slice(0, 1), platform, arch)).toEqual(candidates[0])
    },
  )

  it('does not offer metadata or an installer for another OS or architecture', () => {
    const candidates = assets(
      'SHA256SUMS.txt',
      'snapshot-win-x64.json',
      'snapshot-mac-x64.json',
      'cohort-0.2.0-win-arm64-Setup.exe',
      'cohort-0.2.0-mac-arm64.zip',
      'cohort-windows-arm64-x64.exe',
      'cohort-linux-x64.zip',
    )
    expect(selectPlatformAsset(candidates, 'win32', 'x64')).toBeNull()
    expect(selectPlatformAsset(candidates, 'darwin', 'x64')).toBeNull()
    expect(selectPlatformAsset(candidates, 'linux', 'x64')).toBeNull()
  })
})

it.each([true, false])('formats concise diagnostics (packaged: %s)', (packaged) => {
  expect(formatDiagnosticsSummary({ ...updateAppInfo, packaged })).toBe(
    `cohort 0.1.0 (${packaged ? 'packaged' : 'dev'})\n` +
      'Platform: win32 / x64 (OS 10.0.26100)\nElectron: 42.0.0\nChromium: 148.0.0.0\nNode.js: 24.0.0',
  )
})

describe('update URL contracts', () => {
  it.each([
    'http://github.com/cohort-intelligence/cohort',
    'javascript:void(0)',
    'https://user:password@github.com/cohort-intelligence/cohort',
    ' https://github.com/cohort-intelligence/cohort',
    'https://github.com/cohort intelligence/cohort',
    'https://github.com/cohort-intelligence/\tcohort',
    'https://github.com/cohort-intelligence/cohort\n',
  ])('rejects %j', (url) => {
    expect(httpsUrlSchema.safeParse(url).success).toBe(false)
  })

  it('enforces HTTPS and release notes bounds in nested snapshot data', () => {
    expect(appInfoSchema.safeParse(updateAppInfo).success).toBe(true)
    expect(
      appInfoSchema.safeParse({ ...updateAppInfo, issuesUrl: 'http://github.com' }).success,
    ).toBe(false)
    const latest = {
      version: '0.2.0',
      tagName: 'v0.2.0',
      name: 'cohort 0.2.0',
      notes: 'x'.repeat(64_000),
      publishedAt: null,
      releaseUrl: `${updateAppInfo.releasesUrl}/tag/v0.2.0`,
      recommendedAsset: null,
      checksumsUrl: null,
    }
    const state = {
      status: 'available',
      currentVersion: '0.1.0',
      checkedAt: 1,
      latest,
      error: null,
    }
    expect(updateStateSchema.safeParse(state).success).toBe(true)
    expect(
      updateStateSchema.safeParse({ ...state, latest: { ...latest, notes: `${latest.notes}x` } })
        .success,
    ).toBe(false)
    expect(
      updateStateSchema.safeParse({
        ...state,
        latest: { ...latest, checksumsUrl: 'http://github.com' },
      }).success,
    ).toBe(false)
  })
})
