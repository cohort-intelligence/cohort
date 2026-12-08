import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { extractReleaseNotes } from './release/changelog'
import {
  buildPreviewVersion,
  isPrereleaseVersion,
  readAndVerifyPackageVersions,
} from './release/version'

export interface ResolvedRelease {
  mode: 'release' | 'preview'
  version: string
  tag: string
  prerelease: boolean
  shouldCreateRelease: boolean
  winAssetName: string
  macAssetName: string
  notes: string
}

export function resolveReleasePlan(options: {
  branch: string
  sha: string
  baseVersion: string
  changelog: string
  publishPrerelease: boolean
  date?: Date
}): ResolvedRelease {
  const branch = options.branch.trim().replace(/^refs\/heads\//, '')
  const isMain = branch === 'main'

  if (isMain) {
    const version = options.baseVersion
    const prerelease = isPrereleaseVersion(version)
    const extracted = extractReleaseNotes(options.changelog, version)
    if (extracted === null && !prerelease) {
      throw new Error(
        `CHANGELOG.md has no release section for "${version}". Add "## [${version}] - YYYY-MM-DD" via "npm run release:prepare -- ${version}" before releasing from main.`,
      )
    }
    const notes =
      extracted ??
      `Prerelease build \`${version}\` from \`main\` (\`${options.sha.slice(0, 12)}\`).\n\n> Local/CI builds are currently unsigned on Windows and ad-hoc signed on macOS.`
    return {
      mode: 'release',
      version,
      tag: `v${version}`,
      prerelease,
      shouldCreateRelease: true,
      winAssetName: `Cohort-${version}-win-x64-Setup.exe`,
      macAssetName: `Cohort-${version}-mac-arm64.zip`,
      notes,
    }
  }

  const version = buildPreviewVersion({
    baseVersion: options.baseVersion,
    branch,
    sha: options.sha,
    date: options.date,
  })
  const notes = [
    `Preview build from branch \`${branch}\` at commit \`${options.sha.slice(0, 12)}\`.`,
    '',
    `- Base version: \`${options.baseVersion}\``,
    `- Preview version: \`${version}\``,
    '- This is an unsigned / ad-hoc signed branch build intended for testing only.',
  ].join('\n')
  return {
    mode: 'preview',
    version,
    tag: `v${version}`,
    prerelease: true,
    shouldCreateRelease: options.publishPrerelease,
    winAssetName: `Cohort-${version}-win-x64-Setup.exe`,
    macAssetName: `Cohort-${version}-mac-arm64.zip`,
    notes,
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      branch: { type: 'string' },
      sha: { type: 'string' },
      'publish-prerelease': { type: 'string' },
      'notes-output': { type: 'string' },
      'github-output': { type: 'string' },
    },
  })
  const branch = values.branch
  const sha = values.sha
  if (!branch || !sha) {
    throw new Error('Required arguments: --branch <name> --sha <commit>.')
  }

  const root = fileURLToPath(new URL('..', import.meta.url))
  const baseVersion = await readAndVerifyPackageVersions(root)
  const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
  const publishPrerelease = values['publish-prerelease'] === 'true'

  const plan = resolveReleasePlan({
    branch,
    sha,
    baseVersion,
    changelog,
    publishPrerelease,
  })

  if (values['notes-output']) {
    await writeFile(values['notes-output'], `${plan.notes}\n`, 'utf8')
  }

  const outputs: Record<string, string> = {
    mode: plan.mode,
    version: plan.version,
    tag: plan.tag,
    prerelease: String(plan.prerelease),
    should_create_release: String(plan.shouldCreateRelease),
    win_asset_name: plan.winAssetName,
    mac_asset_name: plan.macAssetName,
  }

  if (values['github-output']) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`)
    await appendFile(values['github-output'], lines.join(''), 'utf8')
  }

  console.log(JSON.stringify(outputs, null, 2))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
