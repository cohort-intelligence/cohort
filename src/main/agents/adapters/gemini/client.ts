import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { constants, accessSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { terminateProcessTree } from '../../../process-tree'
import { providerProcessEnvironment } from '../../../providers/environment'
import { atomicWrite } from '../../../storage/file-operations'
import { InterruptedRun } from '../../runtime/errors'
import { runtimeEnvironment } from '../../runtime/environment'
import { stageInstructionWorkspace } from '../instruction-workspace'

const INSTALL_HELP = 'Install or update Google Antigravity CLI (agy) to 1.5.14 or later.'
const APP_DATA = 'cohort'
export const GEMINI_MCP_SERVER = 'cohort'
const MAX_INPUT = 20_000_000
const MAX_FRAME = 2 * 1024 * 1024
const requestId = z.union([z.number().int().safe(), z.string().max(256)])
const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: requestId.optional(),
  method: z.string().max(128).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number().int(), message: z.string().max(MAX_FRAME) }).optional(),
})

export class GeminiRpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(
      code === -32000
        ? 'Sign in to Google Gemini in Settings → Global → Providers.'
        : /\b(?:quota|resource_exhausted|rate limit|too many requests)\b/i.test(message)
          ? 'The Google Gemini account has reached its quota or rate limit.'
          : `Antigravity CLI could not complete ${method} (ACP code ${code}).`,
    )
  }
}

export function geminiAuthRequired(error: unknown): boolean {
  return error instanceof GeminiRpcError && error.method === 'session/new' && error.code === -32000
}

function environmentValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  return process.platform === 'win32'
    ? env[Object.keys(env).find((name) => name.toUpperCase() === key.toUpperCase()) ?? key]
    : env[key]
}

export function geminiExecutable(env: NodeJS.ProcessEnv): string {
  const windows = process.platform === 'win32'
  const local = environmentValue(env, 'LOCALAPPDATA')
  const home = environmentValue(env, windows ? 'USERPROFILE' : 'HOME') ?? homedir()
  const install = windows ? local && join(local, 'agy', 'bin') : join(home, '.local', 'bin')
  const search = (environmentValue(env, 'PATH') ?? '').split(delimiter)
  for (const directory of [...search, install]) {
    if (!directory || !isAbsolute(directory)) continue
    const path = join(directory, windows ? 'agy.exe' : 'agy')
    try {
      accessSync(path, windows ? constants.F_OK : constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES') throw error
    }
  }
  throw new Error(`Google Antigravity CLI was not found. ${INSTALL_HELP}`)
}

const DESKTOP_DISPLAY_KEYS = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
] as const

export function geminiChildEnvironment(
  parent: NodeJS.ProcessEnv,
  directory: string,
  api?: GeminiApiConnection,
): NodeJS.ProcessEnv {
  // OAuth can open the desktop browser, but API keys, ADC and user CLI settings must not be inherited.
  const child = providerProcessEnvironment(parent, api?.environment)
  if (process.platform !== 'win32') {
    for (const name of DESKTOP_DISPLAY_KEYS) {
      if (parent[name] !== undefined) child[name] = parent[name]
    }
  }
  const home = join(directory, 'home')
  const temp = join(directory, 'temp')
  child.HOME = home
  child.USERPROFILE = home
  child.APPDATA = join(home, 'Roaming')
  child.LOCALAPPDATA = join(home, 'Local')
  child.XDG_CONFIG_HOME = join(home, '.config')
  child.XDG_DATA_HOME = join(home, '.local', 'share')
  child.XDG_CACHE_HOME = join(home, '.cache')
  child.TEMP = temp
  child.TMP = temp
  child.TMPDIR = temp
  if (api) {
    child.GEMINI_API_KEY = api.apiKey
    child.GOOGLE_GEMINI_BASE_URL = api.baseUrl
  }
  return child
}

export interface GeminiClient {
  request(method: string, params: object): Promise<unknown>
  onUpdate?: (value: unknown) => void
}

export interface GeminiApiConnection {
  baseUrl: string
  apiKey: string
  environment?: Record<string, string>
}

class AcpProcess implements GeminiClient {
  onUpdate?: (value: unknown) => void
  private readonly child: ChildProcessWithoutNullStreams
  private readonly exited: Promise<void>
  private buffer = Buffer.alloc(0)
  private nextId = 0
  private pending?: {
    id: number
    method: string
    promptSession?: string
    resolve(value: unknown): void
    reject(error: Error): void
  }
  private failure?: Error
  private closing = false

  constructor(
    executable: string,
    profile: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    useMcp: boolean,
  ) {
    this.child = spawn(
      executable,
      [
        'acp',
        `--gemini-dir=${profile}`,
        `--app-data-dir=${APP_DATA}`,
        `--log-file=${join(cwd, 'acp.log')}`,
        '--include-default-customizations=false',
        '--disable-telemetry',
        '--sandbox',
        // Antigravity requires a worker for ACP-provided HTTP MCP servers.
        ...(useMcp ? ['--process-per-session'] : []),
      ],
      { cwd, env, stdio: 'pipe', detached: process.platform !== 'win32', windowsHide: true },
    )
    this.exited = new Promise((resolve) => {
      this.child.once('close', () => {
        if (!this.closing)
          this.fail(new Error(`Antigravity CLI stopped unexpectedly. ${INSTALL_HELP}`))
        resolve()
      })
    })
    const brokenPipe = () => {
      if (!this.closing) this.fail(new Error('The Antigravity CLI connection was interrupted.'))
    }
    this.child.on('error', () =>
      this.fail(new Error(`Unable to start Antigravity CLI. ${INSTALL_HELP}`)),
    )
    this.child.stdin.on('error', brokenPipe)
    this.child.stdout.on('error', brokenPipe)
    this.child.stderr.on('error', brokenPipe)
    this.child.stderr.resume()
    this.child.stdout.on('data', (chunk: Buffer) => this.accept(chunk))
  }

  request(method: string, params: object): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.pending)
      return Promise.reject(new Error('An Antigravity CLI request is already pending.'))
    const id = ++this.nextId
    const promptSession =
      method === 'session/prompt' && 'sessionId' in params && typeof params.sessionId === 'string'
        ? params.sessionId
        : undefined
    return new Promise((resolve, reject) => {
      this.pending = { id, method, promptSession, resolve, reject }
      this.send({ id, method, params })
    })
  }

  interrupt(): void {
    if (!this.failure && this.pending?.promptSession)
      this.send({ method: 'session/cancel', params: { sessionId: this.pending.promptSession } })
    this.fail(new InterruptedRun())
  }

  async close(): Promise<void> {
    this.closing = true
    this.child.stdin.end()
    if (await this.waitForExit(400)) return
    await terminateProcessTree(this.child)
    if (!(await this.waitForExit(5000))) throw new Error('Antigravity CLI did not exit.')
  }

  private async waitForExit(milliseconds: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.exited.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), milliseconds)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  private send(value: object): void {
    const line = `${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`
    if (Buffer.byteLength(line) > MAX_INPUT) {
      this.fail(
        new Error('Gemini input exceeds 20 MB. Remove attachments or start a new discussion.'),
      )
      return
    }
    this.child.stdin.write(line, (error) => {
      if (error && !this.closing)
        this.fail(new Error('Unable to write to the Antigravity CLI connection.'))
    })
  }

  private accept(chunk: Buffer): void {
    if (this.failure || this.closing) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    try {
      let end: number
      while (!this.failure && (end = this.buffer.indexOf(10)) !== -1) {
        if (end > MAX_FRAME) throw new Error('Antigravity CLI message exceeds the size limit.')
        const line = this.buffer.subarray(0, end)
        this.buffer = this.buffer.subarray(end + 1)
        this.receive(line)
      }
      if (this.buffer.length > MAX_FRAME)
        throw new Error('Antigravity CLI message exceeds the size limit.')
    } catch (error) {
      this.fail(
        error instanceof SyntaxError
          ? new Error('Antigravity CLI returned invalid JSON.')
          : error instanceof Error
            ? error
            : new Error('Antigravity CLI returned an invalid message.'),
      )
    }
  }

  private receive(line: Buffer): void {
    const parsed = messageSchema.safeParse(JSON.parse(line.toString('utf8')))
    if (!parsed.success) throw new Error('Antigravity CLI sent an invalid ACP message.')
    const { id, method, params, error, result } = parsed.data
    if (method !== undefined) {
      if (id === undefined) {
        if (method === 'session/update') this.onUpdate?.(params)
      } else if (method === 'session/request_permission') {
        this.send({ id, result: { outcome: { outcome: 'cancelled' } } })
      } else {
        this.send({ id, error: { code: -32601, message: 'cohort does not expose native tools.' } })
      }
      return
    }
    const pending = this.pending
    if (!pending || pending.id !== id || Object.hasOwn(parsed.data, 'result') === Boolean(error))
      throw new Error('Antigravity CLI sent an unexpected ACP response.')
    this.pending = undefined
    if (error) pending.reject(new GeminiRpcError(pending.method, error.code, error.message))
    else pending.resolve(result)
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    this.buffer = Buffer.alloc(0)
    this.pending?.reject(error)
    this.pending = undefined
  }
}

export async function withGeminiClient<T>(
  directory: string,
  signal: AbortSignal,
  run: (client: GeminiClient, cwd: string) => Promise<T>,
  useMcp = false,
  api?: GeminiApiConnection,
  instructionSource?: string,
): Promise<T> {
  if (signal.aborted) throw new InterruptedRun()
  const env = runtimeEnvironment()
  const executable = geminiExecutable(env)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const scratch = await mkdtemp(join(directory, 'session-'))
  const profile = api ? join(scratch, 'api-profile') : join(directory, 'profile')
  try {
    await Promise.all([
      atomicWrite(join(profile, 'config', 'mcp_config.json'), '{"mcpServers":{}}'),
      atomicWrite(
        join(profile, APP_DATA, 'settings.json'),
        JSON.stringify({
          ...(api ? { modelProvider: 'gemini' } : {}),
          toolPermission: 'strict',
          agentMode: '',
          allowNonWorkspaceAccess: false,
          disableSlashCommands: true,
          useG1Credits: false,
          permissions: {
            allow: [`mcp(${GEMINI_MCP_SERVER}/*)`],
            deny: [
              'command(*)',
              'unsandboxed(*)',
              'read_file(*)',
              'write_file(*)',
              'read_url(*)',
              'execute_url(*)',
              'download_url(*)',
            ],
          },
        }),
      ),
    ])
    const cwd = join(scratch, 'workspace')
    const git = join(cwd, '.git')
    const childEnv = geminiChildEnvironment(env, scratch, api)
    await Promise.all(
      [
        join(git, 'objects'),
        join(git, 'refs'),
        childEnv.APPDATA!,
        childEnv.LOCALAPPDATA!,
        childEnv.TMPDIR!,
      ].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
    )
    // ACP discovers project rules even with default customizations disabled.
    // Mark the scratch root so discovery can't pick up an enclosing repository.
    await writeFile(join(git, 'HEAD'), 'ref: refs/heads/main\n', { mode: 0o600 })
    if (instructionSource) {
      const files = ['AGENTS.md', 'GEMINI.md']
      const directories = ['.agents', '.agent', '_agents', '_agent']
      await stageInstructionWorkspace(
        instructionSource,
        cwd,
        {
          files: [...files, ...directories.flatMap((dir) => files.map((name) => join(dir, name)))],
          rules: directories.map((dir) => join(dir, 'rules')),
        },
        signal,
      )
    }
    if (signal.aborted) throw new InterruptedRun()
    const client = new AcpProcess(executable, profile, cwd, childEnv, useMcp)
    const abort = () => client.interrupt()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const result = await run(client, cwd)
      if (signal.aborted) throw new InterruptedRun()
      return result
    } finally {
      signal.removeEventListener('abort', abort)
      await client.close()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 2 })
  }
}
