import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { run } from './packaging/commands'
import { prepareChangelog } from './release/changelog'
import { assertValidSemver, readAndVerifyPackageVersions } from './release/version'

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      date: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (values.help || positionals.length === 0) {
    console.log(
      'Usage: npm run release:prepare -- <version> [--date YYYY-MM-DD]\n' +
        'Updates package.json, package-lock.json, and CHANGELOG.md for a Release PR.',
    )
    if (!values.help) process.exitCode = 1
    return
  }

  const version = assertValidSemver(positionals[0]!)
  const date = values.date ?? todayUtc()
  const root = fileURLToPath(new URL('..', import.meta.url))
  const npmCli = process.env.npm_execpath
  if (!npmCli) throw new Error('Run this script via npm run release:prepare -- <version>.')

  const pkg = z
    .object({
      repository: z.union([z.string(), z.object({ url: z.string() })]).optional(),
    })
    .parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')))
  const repositoryUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url

  const changelogPath = join(root, 'CHANGELOG.md')
  const originalChangelog = await readFile(changelogPath, 'utf8')
  const updatedChangelog = prepareChangelog(originalChangelog, { version, date, repositoryUrl })

  run(
    process.execPath,
    [npmCli, 'version', version, '--no-git-tag-version', '--allow-same-version'],
    {
      cwd: root,
    },
  )
  await writeFile(changelogPath, updatedChangelog, 'utf8')
  await readAndVerifyPackageVersions(root, version)

  console.log(
    `\nPrepared release ${version} (${date}):\n` +
      '  - Updated package.json and package-lock.json\n' +
      '  - Moved "## [Unreleased]" entries into CHANGELOG.md\n\n' +
      'Next steps:\n' +
      '  1. Review the diff and open a Release PR to main.\n' +
      '  2. After the Release PR merges, run the Release workflow on main to build and publish the GitHub Release.',
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
