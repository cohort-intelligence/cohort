import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { hasErrorCode } from '../../projects/project-files'

export function runtimeEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
  if (process.platform !== 'win32') {
    const nvm = join(env.NVM_DIR ?? join(homedir(), '.nvm'), 'versions', 'node')
    let versions: string[] = []
    try {
      versions = readdirSync(nvm)
        .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
        .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
        .map((name) => join(nvm, name, 'bin'))
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
    }
    env[key] = [
      env[key] ?? '',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      ...versions,
      '/usr/bin',
      '/bin',
    ]
      .filter(Boolean)
      .join(delimiter)
  }
  return env
}
