import { assertValidSemver, isValidSemver } from './version'

export const ALLOWED_CHANGE_CATEGORIES = [
  'Added',
  'Changed',
  'Deprecated',
  'Removed',
  'Fixed',
  'Security',
] as const

export const UNRELEASED_HINT_COMMENT =
  '<!-- Add user-facing changes under this section. Run `npm run release:prepare -- <version>` to cut a release. -->'

const UNRELEASED_HEADING = /^## \[Unreleased\]$/
const RELEASE_HEADING = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/
const LINK_DEFINITION = /^\[([^\]]+)\]:\s+(\S+)$/
const FENCE_PATTERN = /^```/

export interface ChangelogSection {
  kind: 'unreleased' | 'release'
  version?: string
  date?: string
  line: number
  body: string
}

export interface ParsedChangelog {
  unreleased?: ChangelogSection
  releases: ChangelogSection[]
  links: Map<string, { url: string; line: number }>
  errors: string[]
}

export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  )
}

function stripCommentsAndTrim(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?-->/g, '').trim()
}

export function parseChangelog(markdown: string): ParsedChangelog {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const errors: string[] = []
  const links = new Map<string, { url: string; line: number }>()
  const seenVersions = new Set<string>()
  const sections: {
    kind: 'unreleased' | 'release'
    version?: string
    date?: string
    line: number
    startContentLine: number
    endLine: number
  }[] = []

  let inFence = false
  let currentCategories = new Set<string>()
  let linkBlockStart: number | undefined

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const lineNumber = index + 1
    if (FENCE_PATTERN.test(line.trimStart())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const linkMatch = LINK_DEFINITION.exec(line)
    if (linkMatch) {
      const label = linkMatch[1]!
      const url = linkMatch[2]!
      if (linkBlockStart === undefined) linkBlockStart = index
      if (links.has(label)) {
        errors.push(`Line ${lineNumber}: duplicate link definition "[${label}]".`)
      } else {
        links.set(label, { url, line: lineNumber })
      }
      continue
    }

    if (line.startsWith('## ')) {
      if (sections.length > 0) {
        sections[sections.length - 1]!.endLine = index
      }
      currentCategories = new Set<string>()
      if (UNRELEASED_HEADING.test(line)) {
        if (sections.some((section) => section.kind === 'unreleased')) {
          errors.push(`Line ${lineNumber}: duplicate "## [Unreleased]" heading.`)
        } else if (sections.length > 0) {
          errors.push(`Line ${lineNumber}: "## [Unreleased]" must be the first "## " section.`)
        }
        sections.push({
          kind: 'unreleased',
          line: lineNumber,
          startContentLine: index + 1,
          endLine: lines.length,
        })
        continue
      }
      const releaseMatch = RELEASE_HEADING.exec(line)
      if (!releaseMatch) {
        errors.push(
          `Line ${lineNumber}: invalid release heading "${line}". Expected "## [<version>] - YYYY-MM-DD" (for example, "## [0.2.0] - 2026-12-07").`,
        )
        continue
      }
      const version = releaseMatch[1]!
      const date = releaseMatch[2]!
      if (!isValidSemver(version)) {
        errors.push(`Line ${lineNumber}: invalid SemVer version "${version}" in heading "${line}".`)
      }
      if (!isValidCalendarDate(date)) {
        errors.push(`Line ${lineNumber}: invalid calendar date "${date}" in heading "${line}".`)
      }
      if (seenVersions.has(version)) {
        errors.push(`Line ${lineNumber}: duplicate release version "${version}".`)
      }
      seenVersions.add(version)
      sections.push({
        kind: 'release',
        version,
        date,
        line: lineNumber,
        startContentLine: index + 1,
        endLine: lines.length,
      })
      continue
    }

    if (line.startsWith('### ') && sections.length > 0) {
      const category = line.slice(4).trim()
      if (!(ALLOWED_CHANGE_CATEGORIES as readonly string[]).includes(category)) {
        errors.push(
          `Line ${lineNumber}: invalid category heading "${line}". Allowed categories: ${ALLOWED_CHANGE_CATEGORIES.join(', ')}.`,
        )
      } else if (currentCategories.has(category)) {
        errors.push(`Line ${lineNumber}: duplicate category heading "### ${category}" in section.`)
      } else {
        currentCategories.add(category)
      }
    }
  }

  if (sections.length > 0 && linkBlockStart !== undefined) {
    const last = sections[sections.length - 1]!
    if (linkBlockStart < last.endLine) last.endLine = linkBlockStart
  }

  let unreleased: ChangelogSection | undefined
  const releases: ChangelogSection[] = []

  for (const section of sections) {
    const rawBody = lines.slice(section.startContentLine, section.endLine).join('\n').trim()
    const cleanBody = stripCommentsAndTrim(rawBody)
    const entry: ChangelogSection = {
      kind: section.kind,
      ...(section.version ? { version: section.version } : {}),
      ...(section.date ? { date: section.date } : {}),
      line: section.line,
      body: cleanBody,
    }
    if (section.kind === 'unreleased') {
      if (!unreleased) unreleased = entry
    } else {
      if (!cleanBody) {
        errors.push(
          `Line ${section.line}: release section "[${section.version}]" must not be empty.`,
        )
      }
      releases.push(entry)
    }
  }

  if (!unreleased) {
    errors.push('Missing required "## [Unreleased]" section.')
  }

  if (links.size > 0) {
    if (!links.has('Unreleased')) {
      errors.push('Link definitions are present, but "[Unreleased]" link definition is missing.')
    }
    for (const release of releases) {
      if (release.version && !links.has(release.version)) {
        errors.push(
          `Line ${release.line}: missing link definition "[${release.version}]: ..." at the bottom of CHANGELOG.md.`,
        )
      }
    }
  }

  return { unreleased, releases, links, errors }
}

export function validateChangelog(markdown: string): ParsedChangelog {
  const parsed = parseChangelog(markdown)
  if (parsed.errors.length > 0) {
    throw new Error(
      `CHANGELOG.md validation failed:\n${parsed.errors.map((error) => `  - ${error}`).join('\n')}`,
    )
  }
  return parsed
}

export function extractReleaseNotes(markdown: string, version: string): string | null {
  assertValidSemver(version)
  const parsed = validateChangelog(markdown)
  const section = parsed.releases.find((release) => release.version === version)
  return section ? section.body : null
}

export function normalizeRepositoryUrl(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
}

export function prepareChangelog(
  markdown: string,
  options: { version: string; date: string; repositoryUrl?: string },
): string {
  const version = assertValidSemver(options.version)
  if (!isValidCalendarDate(options.date)) {
    throw new Error(`Invalid release date "${options.date}". Expected YYYY-MM-DD.`)
  }
  const parsed = validateChangelog(markdown)
  if (parsed.releases.some((release) => release.version === version)) {
    throw new Error(`CHANGELOG.md already contains a section for version "${version}".`)
  }
  const unreleased = parsed.unreleased
  if (!unreleased || !unreleased.body) {
    throw new Error(
      `Cannot prepare release ${version}: "## [Unreleased]" in CHANGELOG.md has no entries.`,
    )
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const unreleasedHeadingIndex = unreleased.line - 1
  const nextSectionIndex =
    parsed.releases.length > 0
      ? parsed.releases[0]!.line - 1
      : (() => {
          const firstLink = [...parsed.links.values()].sort((a, b) => a.line - b.line)[0]
          return firstLink ? firstLink.line - 1 : lines.length
        })()

  const headerPart = lines.slice(0, unreleasedHeadingIndex).join('\n').trimEnd()
  const existingReleasesLines = lines.slice(nextSectionIndex)
  const firstLinkOffset = existingReleasesLines.findIndex((line) => LINK_DEFINITION.test(line))
  const existingReleasesPart = (
    firstLinkOffset === -1 ? existingReleasesLines : existingReleasesLines.slice(0, firstLinkOffset)
  )
    .join('\n')
    .trim()

  const repoUrl = options.repositoryUrl ? normalizeRepositoryUrl(options.repositoryUrl) : undefined
  const linkLines: string[] = []
  if (repoUrl) {
    const previousVersion = parsed.releases[0]?.version
    linkLines.push(`[Unreleased]: ${repoUrl}/compare/v${version}...HEAD`)
    linkLines.push(
      previousVersion
        ? `[${version}]: ${repoUrl}/compare/v${previousVersion}...v${version}`
        : `[${version}]: ${repoUrl}/releases/tag/v${version}`,
    )
    for (const [label, entry] of parsed.links) {
      if (label === 'Unreleased' || label === version) continue
      linkLines.push(`[${label}]: ${entry.url}`)
    }
  } else if (parsed.links.size > 0) {
    for (const [label, entry] of parsed.links) {
      linkLines.push(`[${label}]: ${entry.url}`)
    }
  }

  const parts = [
    headerPart,
    `## [Unreleased]\n\n${UNRELEASED_HINT_COMMENT}`,
    `## [${version}] - ${options.date}\n\n${unreleased.body}`,
  ]
  if (existingReleasesPart) parts.push(existingReleasesPart)
  if (linkLines.length > 0) parts.push(linkLines.join('\n'))

  const updated = `${parts.join('\n\n')}\n`
  validateChangelog(updated)
  return updated
}
