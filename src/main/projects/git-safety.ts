import { execFile } from 'node:child_process'
import { devNull } from 'node:os'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const gitNull = process.platform === 'win32' ? 'NUL' : devNull

export function gitEnvironment({ useUserConfig = false } = {}): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of Object.keys(env)) {
    if ((process.platform === 'win32' ? name.toUpperCase() : name).startsWith('GIT_'))
      delete env[name]
  }
  return {
    ...env,
    ...(!useUserConfig && {
      GIT_CONFIG_GLOBAL: gitNull,
      GIT_CONFIG_SYSTEM: gitNull,
      GIT_CONFIG_NOSYSTEM: '1',
    }),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  }
}

export function baseGitArguments(): string[] {
  return [
    '-c',
    `core.hooksPath=${gitNull}`,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.quotePath=false',
    '-c',
    'core.autocrlf=false',
  ]
}

export async function gitArguments(root: string, signal?: AbortSignal): Promise<string[]> {
  const args = baseGitArguments()
  // Even read-only status/diff may execute repository-configured clean filters.
  try {
    const { stdout } = await execute(
      'git',
      [
        ...args,
        'config',
        '--name-only',
        '--get-regexp',
        '^filter\\..*\\.(clean|smudge|process|required)$',
      ],
      { cwd: root, env: gitEnvironment(), timeout: 30_000, signal },
    )
    for (const key of stdout.trim().split(/\r?\n/).filter(Boolean)) {
      args.push('-c', `${key}=${key.endsWith('.required') ? 'false' : ''}`)
    }
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 1)) {
      throw error
    }
  }
  return args
}
