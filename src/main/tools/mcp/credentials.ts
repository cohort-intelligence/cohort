import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runtimeEnvironment } from '../../agents/runtime/environment'
import { ToolFailure } from '../errors'

const execute = promisify(execFile)

const PROCESS_ENVIRONMENT =
  /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|LANG|LC_[A-Z_]+|TZ|UV_[A-Z_]+|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i

export function toolEnvironment(inherit = true): Record<string, string> {
  const environment = runtimeEnvironment()
  for (const key of Object.keys(environment)) {
    if (/^GIT_/i.test(key) || /^(GH_REPO|GH_HOST|GH_DEBUG|GH_FORCE_TTY)$/i.test(key))
      delete environment[key]
  }
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && (inherit || PROCESS_ENVIRONMENT.test(entry[0])),
    ),
  )
}

export async function githubToken(signal: AbortSignal): Promise<string> {
  const environment = toolEnvironment()
  const token = environment.GH_TOKEN || environment.GITHUB_TOKEN
  if (token) return token
  try {
    const result = await execute('gh', ['auth', 'token', '--hostname', 'github.com'], {
      env: { ...environment, GH_PROMPT_DISABLED: '1' },
      signal,
      timeout: 15_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    })
    if (!result.stdout.trim()) throw new Error('GitHub CLI returned an empty credential.')
    return result.stdout.trim()
  } catch (error) {
    if (signal.aborted) throw error
    throw new ToolFailure(
      'GitHub MCP needs authentication. Set GH_TOKEN/GITHUB_TOKEN or run gh auth login --hostname github.com, then retry.',
      'GITHUB_AUTH_REQUIRED',
    )
  }
}
