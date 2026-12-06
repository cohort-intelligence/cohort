import { execFile } from 'node:child_process'
import { access, cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import type { EvalTask } from './tasks'

const execute = promisify(execFile)
const VERIFY_DIRECTORY = '.eval-verify'
const OUTPUT_LIMIT = 4_000

export interface PreparedWorkspace {
  /** Temporary root that holds the project copy and the isolated application data. */
  root: string
  project: string
  data: string
}

export interface Verification {
  passed: boolean
  /** The end of the test output, enough to see which assertion failed. */
  output: string
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

/** Copies the task fixture into a fresh temporary Git repository outside this checkout. */
export async function prepareWorkspace(task: EvalTask): Promise<PreparedWorkspace> {
  const root = await mkdtemp(join(tmpdir(), 'cohort-eval-'))
  const project = join(root, 'project')
  try {
    await cp(join(task.directory, 'project'), project, { recursive: true })
    if (!(await exists(join(project, 'package.json'))))
      await writeFile(
        join(project, 'package.json'),
        `${JSON.stringify(
          {
            name: `eval-${task.id}`,
            private: true,
            type: 'module',
            scripts: { test: 'node --test' },
          },
          null,
          2,
        )}\n`,
      )
    const git = async (...args: string[]) =>
      execute('git', [...(await gitArguments(project)), ...args], {
        cwd: project,
        env: gitEnvironment(),
      })
    await git('init', '--quiet', '--initial-branch=main')
    await git('add', '.')
    await git(
      '-c',
      'user.name=Cohort Eval',
      '-c',
      'user.email=eval@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Evaluation fixture baseline',
    )
    return { root, project, data: join(root, 'data') }
  } catch (error) {
    await removeWorkspace(root)
    throw error
  }
}

/** Applies the reference solution; used to prove tasks are solvable and by scripted runs. */
export async function applySolution(task: EvalTask, project: string): Promise<void> {
  await cp(join(task.directory, 'solution'), project, { recursive: true, force: true })
}

async function testFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true })
  return entries
    .filter((entry) => entry.isFile() && /\.test\.m?js$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
}

async function runTests(project: string, files: string[]): Promise<Verification> {
  if (!files.length) return { passed: false, output: 'No test files were found.' }
  try {
    const { stdout, stderr } = await execute(process.execPath, ['--test', ...files], {
      cwd: project,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    })
    return { passed: true, output: `${stdout}${stderr}`.slice(-OUTPUT_LIMIT) }
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string }
    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}` || (failure.message ?? '')
    return { passed: false, output: output.slice(-OUTPUT_LIMIT) }
  }
}

/** Runs the tests that ship with the fixture, as the Agent itself could. */
export async function runProjectTests(project: string): Promise<Verification> {
  return runTests(project, await testFiles(join(project, 'test')))
}

/** Copies the task's hidden tests into the project and runs them against the result. */
export async function verifyWorkspace(task: EvalTask, project: string): Promise<Verification> {
  const directory = join(project, VERIFY_DIRECTORY)
  await rm(directory, { recursive: true, force: true })
  await cp(join(task.directory, 'verify'), directory, { recursive: true })
  return runTests(project, await testFiles(directory))
}

export async function removeWorkspace(root: string): Promise<void> {
  // Windows may hold handles for a moment after child processes exit.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
