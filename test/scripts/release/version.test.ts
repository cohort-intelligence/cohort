import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertValidSemver,
  buildPreviewVersion,
  formatUtcTimestamp,
  isPrereleaseVersion,
  isValidSemver,
  readAndVerifyPackageVersions,
  sanitizeBranchName,
} from '../../../scripts/release/version'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('release version helpers', () => {
  it('accepts strict SemVer 2.0 versions and rejects leading zeros or invalid identifiers', () => {
    expect(isValidSemver('0.1.0')).toBe(true)
    expect(isValidSemver('1.2.3-rc.1')).toBe(true)
    expect(isValidSemver('0.2.0-feat-oauth.202612071430.g012345')).toBe(true)
    expect(isValidSemver('01.2.3')).toBe(false)
    expect(isValidSemver('0.2.0-012345')).toBe(false)
    expect(isValidSemver('0.2.0-feat_oauth')).toBe(false)
    expect(() => assertValidSemver('v0.2.0')).toThrow('Invalid SemVer')
    expect(isPrereleaseVersion('0.2.0')).toBe(false)
    expect(isPrereleaseVersion('0.2.0-rc.1')).toBe(true)
  })

  it('sanitizes branch names into safe SemVer prerelease slugs', () => {
    expect(sanitizeBranchName('refs/heads/feat/Multi_Agent/v2')).toBe('feat-multi-agent-v2')
    expect(sanitizeBranchName('---///---')).toBe('branch')
    expect(sanitizeBranchName('00123')).toBe('b-00123')
    expect(sanitizeBranchName('feature/very-long-branch-name-exceeding-limit', 20)).toBe(
      'feature-very-long-br',
    )
  })

  it('builds UTC preview versions with sanitized branch, timestamp, and g-prefixed 6-char sha', () => {
    const date = new Date(Date.UTC(2026, 11, 7, 14, 5, 59))
    expect(formatUtcTimestamp(date)).toBe('202612071405')
    // Leading-zero numeric SHA prefix (including 64-char Git SHA-256) remains valid SemVer because of the "g" prefix.
    expect(
      buildPreviewVersion({
        baseVersion: '0.2.0-rc.1',
        branch: 'feat/OAuth_Login',
        sha: '012345abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123',
        date,
      }),
    ).toBe('0.2.0-feat-oauth-login.202612071405.g012345')
  })

  it('verifies package.json and package-lock.json stay in sync', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-version-sync-'))
    tempDirs.push(dir)
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'cohort', version: '0.2.0' }))
    await writeFile(
      join(dir, 'package-lock.json'),
      JSON.stringify({
        name: 'cohort',
        version: '0.2.0',
        packages: { '': { name: 'cohort', version: '0.2.0' } },
      }),
    )
    expect(await readAndVerifyPackageVersions(dir, '0.2.0')).toBe('0.2.0')
    await expect(readAndVerifyPackageVersions(dir, '0.3.0')).rejects.toThrow('Version mismatch')

    await writeFile(
      join(dir, 'package-lock.json'),
      JSON.stringify({
        name: 'cohort',
        version: '0.1.0',
        packages: { '': { name: 'cohort', version: '0.2.0' } },
      }),
    )
    await expect(readAndVerifyPackageVersions(dir)).rejects.toThrow(
      'Version mismatch between package.json',
    )
  })
})
