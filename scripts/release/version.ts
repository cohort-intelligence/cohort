import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

// Strict SemVer 2.0 (major.minor.patch with optional dot-separated prerelease identifiers, no leading zeros on numeric segments).
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?$/

const CORE_VERSION_PATTERN = /^(\d+\.\d+\.\d+)/
const HEX_SHA_PATTERN = /^[0-9a-f]{6,64}$/i

export function isValidSemver(version: string): boolean {
  return SEMVER_PATTERN.test(version)
}

export function assertValidSemver(version: string): string {
  if (!isValidSemver(version)) {
    throw new Error(
      `Invalid SemVer version "${version}". Expected format like "0.2.0" or "0.2.0-rc.1".`,
    )
  }
  return version
}

export function isPrereleaseVersion(version: string): boolean {
  assertValidSemver(version)
  return version.includes('-')
}

export function sanitizeBranchName(branch: string, maxLength = 24): string {
  const stripped = branch.trim().replace(/^refs\/heads\//, '')
  let slug = stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug.length > maxLength) {
    slug = slug.slice(0, maxLength).replace(/-+$/g, '')
  }
  if (!slug) return 'branch'
  // SemVer 2.0 disallows leading zeros in numeric-only prerelease identifiers.
  if (/^0\d+$/.test(slug)) return `b-${slug}`.slice(0, maxLength).replace(/-+$/g, '')
  return slug
}

export function formatUtcTimestamp(date: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
  ].join('')
}

export function buildPreviewVersion(options: {
  baseVersion: string
  branch: string
  sha: string
  date?: Date
}): string {
  assertValidSemver(options.baseVersion)
  const core = CORE_VERSION_PATTERN.exec(options.baseVersion)?.[1]
  if (!core) throw new Error(`Cannot extract core version from "${options.baseVersion}".`)
  const normalizedSha = options.sha.trim().toLowerCase()
  if (!HEX_SHA_PATTERN.test(normalizedSha)) {
    throw new Error(`Invalid Git commit SHA "${options.sha}". Expected at least 6 hex characters.`)
  }
  const branchSlug = sanitizeBranchName(options.branch)
  const timestamp = formatUtcTimestamp(options.date)
  const shortSha = normalizedSha.slice(0, 6)
  // Prefix the short SHA with "g" so numeric-only hashes with leading zeros remain valid SemVer.
  return assertValidSemver(`${core}-${branchSlug}.${timestamp}.g${shortSha}`)
}

const packageVersionSchema = z.object({ version: z.string().min(1) })
const lockfileVersionSchema = z.object({
  version: z.string().min(1),
  packages: z.object({
    '': z.object({ version: z.string().min(1) }),
  }),
})

export async function readAndVerifyPackageVersions(
  root: string,
  expectedVersion?: string,
): Promise<string> {
  const pkg = packageVersionSchema.parse(
    JSON.parse(await readFile(join(root, 'package.json'), 'utf8')),
  )
  const lock = lockfileVersionSchema.parse(
    JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')),
  )
  const version = assertValidSemver(pkg.version)
  if (lock.version !== version || lock.packages[''].version !== version) {
    throw new Error(
      `Version mismatch between package.json (${version}) and package-lock.json (top-level: ${lock.version}, root package: ${lock.packages[''].version}). Run "npm install --package-lock-only" or "npm run release:prepare -- <version>".`,
    )
  }
  if (expectedVersion !== undefined && version !== expectedVersion) {
    throw new Error(
      `Version mismatch: expected "${expectedVersion}", but package.json has "${version}".`,
    )
  }
  return version
}
