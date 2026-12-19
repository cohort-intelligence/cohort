import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { terminateProcessTree, trackProcessTree } from '../process-tree'
import { baseGitArguments, gitEnvironment } from './git-safety'
import { runGit } from './project-files'

interface TransportResult {
  stdout: string
  stderr: string
  code: number | null
  interrupted: boolean
}

function transportCommand(
  directory: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<TransportResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: directory,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
    trackProcessTree(child)
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let launchError: Error | undefined
    let stopping: Promise<void> | undefined
    const stop = (): void => {
      if (stopping) return
      stopping = terminateProcessTree(child)
      void stopping.catch(() => {})
    }
    const collect = (chunk: Buffer, stream: 'stdout' | 'stderr'): void => {
      const limit = 256 * 1024
      const text = chunk.subarray(0, Math.max(0, limit - bytes)).toString('utf8')
      bytes += chunk.length
      if (stream === 'stdout') stdout += text
      else stderr += text
      if (bytes > limit) stop()
    }
    const timer = setTimeout(stop, 30_000)
    child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'))
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'))
    child.once('error', (error) => {
      launchError = error
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (launchError) {
        reject(launchError)
        return
      }
      void (async () => {
        await stopping
        resolve({ stdout, stderr, code, interrupted: Boolean(stopping || signal) })
      })().catch(reject)
    })
  })
}

export async function withGitTransport<T>(
  url: string,
  objects: string,
  head: string,
  use: (run: (args: string[]) => Promise<TransportResult>, destination: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'cohort-git-transport-'))
  try {
    await runGit(
      directory,
      [
        'init',
        '--bare',
        '--quiet',
        '--template=',
        `--object-format=${head.length === 64 ? 'sha256' : 'sha1'}`,
      ],
      { safeArgs: baseGitArguments() },
    )
    // Load the user's credential helpers without loading transport commands from the workspace.
    const env = gitEnvironment({ useUserConfig: true })
    const destination = `cohort:${randomUUID()}`
    Object.assign(env, {
      LC_ALL: 'C',
      GCM_INTERACTIVE: 'Never',
      SSH_ASKPASS_REQUIRE: 'never',
      GIT_ALLOW_PROTOCOL: 'https:ssh:file',
      GIT_OBJECT_DIRECTORY: objects,
      // The exact alias applies the confirmed URL once, even with user URL rewrites.
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${url}.insteadOf`,
      GIT_CONFIG_VALUE_0: destination,
    })
    return await use(
      (args) =>
        transportCommand(
          directory,
          [
            `--git-dir=${directory}`,
            ...baseGitArguments(),
            '-c',
            'core.askPass=',
            '-c',
            'core.sshCommand=ssh -o BatchMode=yes -o StrictHostKeyChecking=yes',
            '-c',
            'credential.interactive=false',
            '-c',
            'http.followRedirects=false',
            '-c',
            'http.sslVerify=true',
            ...args,
          ],
          env,
        ),
      destination,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
