import { spawn } from 'node:child_process'
import { access, mkdir, realpath } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { errorMessage } from '../../shared/contracts'
import { CHECK_STATUS } from '../../shared/execution-values'
import { hasErrorCode, inspectProject } from './project-files'
import { terminateProcessTree } from '../process-tree'

export const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,119}$/
const OUTPUT_LIMIT = 1024 * 1024
const CHECK_TIMEOUT_MS = 120_000

export interface CheckExecution {
  status: 'passed' | 'failed' | 'interrupted'
  exitCode: number | null
  stdout: string
  stderr: string
  output: string
}

async function npmCLI(): Promise<string> {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .flatMap((path) => [
        join(path, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        join(path, 'npm'),
      ]),
  ].filter((path): path is string => Boolean(path))
  for (const candidate of candidates) {
    try {
      const path = await realpath(candidate)
      if (!path.endsWith('npm-cli.js')) continue
      await access(path)
      return path
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ENOTDIR')) throw error
    }
  }
  throw new Error('An installed npm CLI is required to run project checks.')
}

export async function executeProjectCheck(
  directory: string,
  name: string,
  options: {
    signal: AbortSignal
    cacheDirectory: string
    timeoutMs?: number
    outputLimit?: number
    onOutput?: (output: string) => void
  },
): Promise<CheckExecution> {
  if (!CHECK_NAME.test(name)) throw new Error('Unsupported npm script name.')
  const inspection = await inspectProject(directory)
  if (!Object.hasOwn(inspection.scripts, name)) throw new Error(`Unknown project check: ${name}`)
  if (options.signal.aborted) throw new Error('The check was stopped before execution.')
  const cli = await npmCLI()
  await mkdir(options.cacheDirectory, { recursive: true })
  if (options.signal.aborted) throw new Error('The check was stopped before execution.')
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let reason: string | null = null
    let spawnError: string | null = null
    let termination: Promise<void> | null = null
    const child = spawn(process.execPath, [cli, 'run', name, '--'], {
      cwd: directory,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        npm_config_cache: options.cacheDirectory,
        npm_config_update_notifier: 'false',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
      },
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stop = (message: string): void => {
      if (termination) return
      reason = message
      termination = terminateProcessTree(child)
      // The close handler awaits this promise, so cancellation never releases a live check.
      void termination.catch(() => {})
    }
    const abort = (): void => stop('Stopped by the user.')
    const timeout = setTimeout(
      () => stop('Check exceeded its time limit.'),
      options.timeoutMs ?? CHECK_TIMEOUT_MS,
    )
    const output = (chunk: Buffer, stream: 'stdout' | 'stderr'): void => {
      const limit = options.outputLimit ?? OUTPUT_LIMIT
      const remaining = Math.max(0, limit - bytes)
      const text = chunk.subarray(0, remaining).toString('utf8')
      bytes += chunk.length
      if (stream === 'stdout') stdout += text
      else stderr += text
      options.onOutput?.(`stdout:\n${stdout}\nstderr:\n${stderr}`)
      if (bytes > limit) stop('Check output exceeded its limit (truncated).')
    }
    child.stdout.on('data', (chunk: Buffer) => output(chunk, 'stdout'))
    child.stderr.on('data', (chunk: Buffer) => output(chunk, 'stderr'))
    child.on('error', (error) => {
      spawnError = errorMessage(error)
    })
    options.signal.addEventListener('abort', abort, { once: true })
    if (options.signal.aborted) abort()
    child.on('close', (exitCode, signal) => {
      clearTimeout(timeout)
      options.signal.removeEventListener('abort', abort)
      void (async () => {
        if (termination) await termination
        const diagnostic =
          spawnError ?? reason ?? (signal ? `Process exited with signal ${signal}.` : null)
        resolve({
          status: options.signal.aborted
            ? CHECK_STATUS.interrupted
            : diagnostic || exitCode !== 0
              ? CHECK_STATUS.failed
              : CHECK_STATUS.passed,
          exitCode,
          stdout,
          stderr,
          output: `stdout:\n${stdout}\nstderr:\n${stderr}${diagnostic ? `\n${diagnostic}` : ''}`,
        })
      })().catch(reject)
    })
  })
}
