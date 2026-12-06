import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach } from 'vitest'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'

const execute = promisify(execFile)
const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

export async function temporaryDirectory(): Promise<string> {
  await mkdir(join(process.cwd(), '.cohort-test-fixtures'), { recursive: true })
  const directory = await mkdtemp(join(process.cwd(), '.cohort-test-fixtures', 'project-'))
  directories.push(directory)
  return directory
}

export async function testGit(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute(
    'git',
    [...(await gitArguments(root)), '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, env: gitEnvironment() },
  )
  return stdout.trim()
}

export async function makeRepository(): Promise<string> {
  const root = await temporaryDirectory()
  await testGit(root, 'init', '--initial-branch=main', '--quiet')
  await writeFile(join(root, 'feature.ts'), 'export const status = "open"\n')
  await writeFile(join(root, '.gitignore'), 'node_modules/\ndist/\n')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { test: 'node -e "process.exit(0)"' } }),
  )
  await testGit(root, 'add', '.')
  await testGit(
    root,
    '-c',
    'user.name=Cohort Tests',
    '-c',
    'user.email=tests@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Fixture baseline\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  return root
}
