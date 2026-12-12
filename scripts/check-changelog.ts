import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { extractReleaseNotes, validateChangelog } from './release/changelog'
import { readAndVerifyPackageVersions } from './release/version'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      extract: { type: 'string' },
      output: { type: 'string' },
      'allow-missing': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'Usage: npm run check:changelog [-- --extract <version> [--output <path>] [--allow-missing]]\n' +
        'Validates CHANGELOG.md formatting and package.json/package-lock.json version consistency.',
    )
    return
  }

  const root = fileURLToPath(new URL('..', import.meta.url))
  const markdown = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
  const parsed = validateChangelog(markdown)
  const packageVersion = await readAndVerifyPackageVersions(root)

  if (values.extract) {
    const notes = extractReleaseNotes(markdown, values.extract)
    if (notes === null) {
      if (!values['allow-missing']) {
        throw new Error(
          `CHANGELOG.md has no section for version "${values.extract}". Add "## [${values.extract}] - YYYY-MM-DD" (or run "npm run release:prepare -- ${values.extract}").`,
        )
      }
      if (values.output) await writeFile(values.output, '', 'utf8')
      return
    }
    const content = `${notes}\n`
    if (values.output) await writeFile(values.output, content, 'utf8')
    else process.stdout.write(content)
    return
  }

  console.log(
    `CHANGELOG.md OK (${parsed.releases.length} released version(s), package version ${packageVersion}).`,
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
