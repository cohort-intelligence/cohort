import { z } from 'zod'
import { BRAND } from './brand'

export const UPDATE_STATUS = {
  idle: 'idle',
  checking: 'checking',
  available: 'available',
  upToDate: 'up-to-date',
  error: 'error',
} as const
export const updateStatusSchema = z.enum(UPDATE_STATUS)
export type UpdateStatus = z.infer<typeof updateStatusSchema>

export const httpsUrlSchema = z
  .string()
  .max(4096)
  .refine((value) => {
    if (!/^https:\/\/[^/\\?#]/i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return false
    const url = URL.parse(value)
    return url !== null && url.protocol === 'https:' && !url.username && !url.password
  }, 'Expected an HTTPS URL without credentials.')

export const appInfoSchema = z.strictObject({
  name: z.string().min(1),
  version: z.string().min(1),
  packaged: z.boolean(),
  platform: z.string().min(1),
  arch: z.string().min(1),
  electron: z.string().min(1),
  chromium: z.string().min(1),
  node: z.string().min(1),
  osRelease: z.string().min(1),
  repositoryUrl: httpsUrlSchema,
  releasesUrl: httpsUrlSchema,
  issuesUrl: httpsUrlSchema,
  licenseUrl: httpsUrlSchema,
  license: z.string().min(1),
})
export type AppInfo = z.infer<typeof appInfoSchema>

export const releaseAssetSchema = z.strictObject({
  name: z.string().min(1).max(255),
  url: httpsUrlSchema,
  size: z.number().int().nonnegative(),
})
export type ReleaseAsset = z.infer<typeof releaseAssetSchema>

export const updateReleaseSchema = z.strictObject({
  version: z.string().min(1),
  tagName: z.string().min(1),
  name: z.string(),
  notes: z.string().max(64_000),
  publishedAt: z.string().nullable(),
  releaseUrl: httpsUrlSchema,
  recommendedAsset: releaseAssetSchema.nullable(),
  checksumsUrl: httpsUrlSchema.nullable(),
})
export type UpdateRelease = z.infer<typeof updateReleaseSchema>

export const updateStateSchema = z.strictObject({
  status: updateStatusSchema,
  currentVersion: z.string(),
  checkedAt: z.number().int().nonnegative().nullable(),
  latest: updateReleaseSchema.nullable(),
  error: z.string().max(2000).nullable(),
})
export type UpdateState = z.infer<typeof updateStateSchema>

export function initialUpdateState(currentVersion: string): UpdateState {
  return { status: UPDATE_STATUS.idle, currentVersion, checkedAt: null, latest: null, error: null }
}

interface Semver {
  major: string
  minor: string
  patch: string
  prerelease: readonly string[]
}

const semverPattern =
  /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const numericIdentifier = /^[0-9]+$/

export function parseSemver(version: string): Semver | null {
  const match = semverPattern.exec(version)
  if (!match || match[0] !== version) return null
  const [, major, minor, patch, preview] = match
  if (!major || !minor || !patch) return null
  const prerelease = preview?.split('.') ?? []
  if (
    prerelease.some(
      (part) => part.length > 1 && part.startsWith('0') && numericIdentifier.test(part),
    )
  )
    return null
  return { major, minor, patch, prerelease }
}

function compareText(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1
}

// Compare digit strings without losing precision on large SemVer identifiers.
function compareNumeric(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  return compareText(left, right)
}

export function compareSemver(left: Semver, right: Semver): number
export function compareSemver(left: string, right: string): number | null
export function compareSemver(left: Semver | string, right: Semver | string): number | null {
  const a = typeof left === 'string' ? parseSemver(left) : left
  const b = typeof right === 'string' ? parseSemver(right) : right
  if (!a || !b) return null
  const core =
    compareNumeric(a.major, b.major) ||
    compareNumeric(a.minor, b.minor) ||
    compareNumeric(a.patch, b.patch)
  if (core) return core
  if (a.prerelease.length === 0 || b.prerelease.length === 0)
    return Number(b.prerelease.length > 0) - Number(a.prerelease.length > 0)
  for (const [index, first] of a.prerelease.entries()) {
    const second = b.prerelease[index]
    if (second === undefined) return 1
    if (first === second) continue
    const aNumeric = numericIdentifier.test(first)
    const bNumeric = numericIdentifier.test(second)
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return aNumeric ? compareNumeric(first, second) : compareText(first, second)
  }
  return a.prerelease.length === b.prerelease.length ? 0 : -1
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) === 1
}

const assetArchitectures = {
  x64: /(?:^|[^a-z0-9])(?:x64|amd64|x86[-_]64)(?:$|[^a-z0-9])/,
  arm64: /(?:^|[^a-z0-9])(?:arm64|aarch64)(?:$|[^a-z0-9])/,
  ia32: /(?:^|[^a-z0-9])(?:ia32|i[3-6]86|x86(?![-_]64))(?:$|[^a-z0-9])/,
  arm: /(?:^|[^a-z0-9])(?:arm|armv7l?)(?:$|[^a-z0-9])/,
}

export function selectPlatformAsset(
  assets: readonly ReleaseAsset[],
  platform: string,
  arch: string,
): ReleaseAsset | null {
  if (platform !== 'win32' && platform !== 'darwin') return null
  const windows = platform === 'win32'
  const exactSuffix =
    windows && arch === 'x64'
      ? '-win-x64-Setup.exe'
      : platform === 'darwin' && arch === 'arm64'
        ? '-mac-arm64.zip'
        : null
  const prefix = `${BRAND.displayName}-`
  const preferred =
    exactSuffix &&
    assets.find(
      ({ name }) =>
        name.startsWith(prefix) &&
        name.endsWith(exactSuffix) &&
        parseSemver(name.slice(prefix.length, -exactSuffix.length)) !== null,
    )
  if (preferred) return preferred

  const platformToken = windows ? /\b(?:windows|win(?:32|64)?)\b/ : /\b(?:macos|mac|darwin|osx)\b/
  const extension = windows ? /\.exe$/ : /\.(?:zip|dmg)$/
  return (
    assets.find(({ name }) => {
      const normalized = name.toLowerCase()
      if (normalized === 'sha256sums.txt' || /^snapshot-.*\.json$/.test(normalized)) return false
      if (!extension.test(normalized) || !platformToken.test(normalized.replaceAll('_', '-')))
        return false
      const matches = Object.entries(assetArchitectures).filter(([, token]) =>
        token.test(normalized),
      )
      return matches.length === 1 && matches[0]?.[0] === arch
    }) ?? null
  )
}

export function formatDiagnosticsSummary(info: AppInfo): string {
  return [
    `${info.name} ${info.version} (${info.packaged ? 'packaged' : 'dev'})`,
    `Platform: ${info.platform} / ${info.arch} (OS ${info.osRelease})`,
    `Electron: ${info.electron}`,
    `Chromium: ${info.chromium}`,
    `Node.js: ${info.node}`,
  ].join('\n')
}
