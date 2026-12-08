import { describe, expect, it } from 'vitest'
import {
  extractReleaseNotes,
  isValidCalendarDate,
  parseChangelog,
  prepareChangelog,
  validateChangelog,
} from '../../../scripts/release/changelog'

const sampleChangelog = `# Changelog

All notable changes to Cohort will be documented in this file.

## [Unreleased]

<!-- Add user-facing changes under this section. -->

### Added

- Support custom release workflows.

### Fixed

- Fix packaging version override.
`

describe('CHANGELOG.md validation, extraction, and preparation', () => {
  it('validates real calendar dates and rejects impossible dates', () => {
    expect(isValidCalendarDate('2026-12-07')).toBe(true)
    expect(isValidCalendarDate('2024-02-29')).toBe(true)
    expect(isValidCalendarDate('2026-02-29')).toBe(false)
    expect(isValidCalendarDate('2026-13-01')).toBe(false)
    expect(isValidCalendarDate('2026-2-7')).toBe(false)
  })

  it('cuts a first and second release cleanly with compare links and extracts release notes', () => {
    const first = prepareChangelog(sampleChangelog, {
      version: '0.1.0',
      date: '2026-12-07',
      repositoryUrl: 'git+https://github.com/cohort-intelligence/cohort.git',
    })
    expect(first).toContain('## [Unreleased]')
    expect(first).toContain('## [0.1.0] - 2026-12-07')
    expect(first).toContain(
      '[Unreleased]: https://github.com/cohort-intelligence/cohort/compare/v0.1.0...HEAD',
    )
    expect(first).toContain(
      '[0.1.0]: https://github.com/cohort-intelligence/cohort/releases/tag/v0.1.0',
    )

    const notes = extractReleaseNotes(first, '0.1.0')
    expect(notes).toContain('### Added')
    expect(notes).toContain('Support custom release workflows.')
    expect(notes).not.toContain('<!--')
    expect(extractReleaseNotes(first, '9.9.9')).toBeNull()

    const withNextChanges = first.replace(
      '<!-- Add user-facing changes under this section. Run `npm run release:prepare -- <version>` to cut a release. -->',
      '### Fixed\n\n- Second release fix.',
    )
    const second = prepareChangelog(withNextChanges, {
      version: '0.2.0',
      date: '2026-12-15',
      repositoryUrl: 'https://github.com/cohort-intelligence/cohort',
    })
    expect(second).toContain(
      '[Unreleased]: https://github.com/cohort-intelligence/cohort/compare/v0.2.0...HEAD',
    )
    expect(second).toContain(
      '[0.2.0]: https://github.com/cohort-intelligence/cohort/compare/v0.1.0...v0.2.0',
    )
    expect(second).toContain(
      '[0.1.0]: https://github.com/cohort-intelligence/cohort/releases/tag/v0.1.0',
    )
    expect(extractReleaseNotes(second, '0.2.0')).toBe('### Fixed\n\n- Second release fix.')
  })

  it('rejects malformed release headings, invalid dates, unknown categories, empty sections, duplicates, and missing links', () => {
    const broken = `# Changelog

## [Unreleased]

## 0.1.0 - 2026-12-07

### Added

- Missing brackets.

## [0.2.0] - 2026-02-30

### UnknownCategory

- Bad date and category.

## [0.2.0] - 2026-12-07

## [0.3.0] - 2026-12-08

### Added

- Missing link below.

[Unreleased]: https://example.com/compare/v0.3.0...HEAD
`
    const parsed = parseChangelog(broken)
    expect(parsed.errors.some((error) => error.includes('invalid release heading'))).toBe(true)
    expect(parsed.errors.some((error) => error.includes('invalid calendar date'))).toBe(true)
    expect(parsed.errors.some((error) => error.includes('invalid category heading'))).toBe(true)
    expect(parsed.errors.some((error) => error.includes('duplicate release version'))).toBe(true)
    expect(parsed.errors.some((error) => error.includes('must not be empty'))).toBe(true)
    expect(parsed.errors.some((error) => error.includes('missing link definition "[0.3.0]:'))).toBe(
      true,
    )
    expect(() => validateChangelog(broken)).toThrow('CHANGELOG.md validation failed')
  })

  it('refuses to cut a release when Unreleased has no entries', () => {
    const emptyUnreleased = `# Changelog

## [Unreleased]

<!-- Only a comment -->

## [0.1.0] - 2026-12-07

### Added

- Initial release.
`
    expect(() =>
      prepareChangelog(emptyUnreleased, { version: '0.2.0', date: '2026-12-08' }),
    ).toThrow('has no entries')
  })
})
