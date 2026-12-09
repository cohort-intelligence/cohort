import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { errorMessage } from '../../../../shared/contracts'
import { terminateProcessTree, trackProcessTree } from '../../../process-tree'

export const CODEX_MESSAGE_LIMIT = 32 * 1024 * 1024
const MAX_QUEUED_MESSAGES = 1024
const MAX_PENDING_REQUESTS = 64
const MAX_SERVER_REQUESTS = 1000
const REQUEST_TIMEOUT = 30_000
const require = createRequire(import.meta.url)

const idSchema = z.union([z.string().min(1).max(256), z.number().int().safe()])
const envelopeSchema = z.object({
  id: idSchema.optional(),
  method: z.string().min(1).max(256).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z
    .object({ code: z.number(), message: z.string(), data: z.unknown().optional() })
    .optional(),
})

export type CodexRequestId = z.infer<typeof idSchema>
export interface CodexMessage {
  id?: CodexRequestId
  method: string
  params: unknown
}
export interface CodexSession {
  request(method: string, params: unknown): Promise<unknown>
  notify(method: string, params: unknown): Promise<void>
  respond(id: CodexRequestId, result: unknown): Promise<void>
  reject(id: CodexRequestId, message: string): Promise<void>
  next(): Promise<CodexMessage>
  close(): Promise<void>
}
export interface CodexClientOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  configOverrides?: string[]
}
interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

export function bundledCodexExecutable(
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
  resolvePackage: (name: string) => string = (name) => require.resolve(name),
): string {
  const targets: Record<string, string> = {
    'linux-x64': 'x86_64-unknown-linux-musl',
    'linux-arm64': 'aarch64-unknown-linux-musl',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
    'win32-x64': 'x86_64-pc-windows-msvc',
    'win32-arm64': 'aarch64-pc-windows-msvc',
  }
  const target = targets[`${platform}-${architecture}`]
  if (!target) throw new Error(`Codex is not bundled for ${platform}/${architecture}.`)
  let manifest: string
  try {
    manifest = resolvePackage(`@openai/codex-${platform}-${architecture}/package.json`)
  } catch (error) {
    throw new Error(
      `The bundled Codex runtime is missing. Reinstall Cohort. ${errorMessage(error)}`,
    )
  }
  const executable = join(
    dirname(manifest),
    'vendor',
    target,
    'bin',
    platform === 'win32' ? 'codex.exe' : 'codex',
  )
  if (!existsSync(executable))
    throw new Error('The bundled Codex executable is missing. Reinstall Cohort.')
  return executable
}

export class CodexClient implements CodexSession {
  private readonly process: ChildProcessWithoutNullStreams
  private readonly pending = new Map<CodexRequestId, PendingRequest>()
  private readonly serverRequests = new Set<CodexRequestId>()
  private readonly queue: { message: CodexMessage; bytes: number }[] = []
  private waiter: { resolve(message: CodexMessage): void; reject(error: Error): void } | undefined
  private buffer = Buffer.alloc(0)
  private queuedBytes = 0
  private sequence = 0
  private stderr = ''
  private failure: Error | undefined
  private closing: Promise<void> | undefined
  private readonly exited: Promise<void>

  constructor(options: CodexClientOptions, executable = bundledCodexExecutable()) {
    this.process = spawn(
      executable,
      [
        'app-server',
        '--strict-config',
        ...(options.configOverrides ?? []).flatMap((value) => ['-c', value]),
      ],
      {
        cwd: options.cwd,
        env: options.env,
        stdio: 'pipe',
        detached: process.platform !== 'win32',
        windowsHide: true,
      },
    )
    trackProcessTree(this.process)
    this.exited = new Promise<void>((resolve) => {
      this.process.once('close', (code, signal) => {
        if (!this.closing)
          this.fail(
            new Error(
              `Codex app-server ended unexpectedly (${signal ?? code}).${this.stderr ? `\n${this.stderr}` : ''}`,
            ),
          )
        resolve()
      })
      this.process.on('error', (error) => {
        this.fail(error)
        if (this.process.pid === undefined) resolve()
      })
    })
    this.process.stdin.on('error', (error) => {
      if (!this.closing) this.fail(error)
    })
    this.process.stdout.on('data', (chunk: Buffer) => this.accept(chunk))
    this.process.stdout.on('error', (error) => {
      if (!this.closing) this.fail(error)
    })
    this.process.stderr.setEncoding('utf8')
    this.process.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096)
    })
    this.process.stderr.on('error', (error) => {
      if (!this.closing) this.fail(error)
    })
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.pending.size >= MAX_PENDING_REQUESTS)
      return Promise.reject(new Error('Too many pending Codex app-server requests.'))
    const id = `cohort:${++this.sequence}`
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(new Error(`Codex app-server request "${method}" timed out.`)),
        REQUEST_TIMEOUT,
      )
      this.pending.set(id, { resolve, reject, timer })
    })
    void this.write({ id, method, params }).then(
      () => {},
      (error: unknown) => this.fail(new Error(errorMessage(error))),
    )
    return result
  }

  notify(method: string, params: unknown): Promise<void> {
    return this.write({ method, params })
  }

  respond(id: CodexRequestId, result: unknown): Promise<void> {
    return this.write({ id, result })
  }

  reject(id: CodexRequestId, message: string): Promise<void> {
    return this.write({ id, error: { code: -32601, message } })
  }

  next(): Promise<CodexMessage> {
    if (this.failure) return Promise.reject(this.failure)
    const entry = this.queue.shift()
    if (entry) {
      this.queuedBytes -= entry.bytes
      return Promise.resolve(entry.message)
    }
    if (this.waiter) return Promise.reject(new Error('Codex has more than one event consumer.'))
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject }
    })
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      this.fail(new Error('Codex app-server is closed.'))
      this.process.stdin.end()
      if (await this.waitForExit(2000)) return
      let terminationError: Error | undefined
      try {
        await terminateProcessTree(this.process)
      } catch (error) {
        terminationError = new Error(
          `Codex app-server termination failed: ${errorMessage(error)}`,
          {
            cause: error,
          },
        )
      }
      if (await this.waitForExit(8000)) return
      throw terminationError ?? new Error('Codex app-server did not stop after cancellation.')
    })
    return this.closing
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

  private write(value: unknown): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    const text = `${JSON.stringify(value)}\n`
    if (Buffer.byteLength(text) > CODEX_MESSAGE_LIMIT)
      return Promise.reject(new Error('Codex app-server request exceeds the message size limit.'))
    return new Promise((resolve, reject) => {
      this.process.stdin.write(text, (error) => (error ? reject(error) : resolve()))
    })
  }

  private accept(chunk: Buffer): void {
    if (this.failure || this.closing) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    try {
      let end: number
      while ((end = this.buffer.indexOf(10)) !== -1) {
        if (end > CODEX_MESSAGE_LIMIT) throw new Error('Codex app-server message is too large.')
        const line = this.buffer.subarray(0, end)
        this.buffer = this.buffer.subarray(end + 1)
        if (line.length === 0) continue
        const parsed = envelopeSchema.safeParse(JSON.parse(line.toString('utf8')))
        if (!parsed.success) throw new Error('Invalid Codex app-server message.')
        const frame = parsed.data
        if (frame.method) {
          if (Object.hasOwn(frame, 'result') || frame.error)
            throw new Error('Invalid Codex app-server request.')
          if (frame.id !== undefined) {
            if (this.serverRequests.has(frame.id))
              throw new Error('Codex app-server repeated a request ID.')
            if (this.serverRequests.size >= MAX_SERVER_REQUESTS)
              throw new Error('Codex app-server exceeded the request limit.')
            this.serverRequests.add(frame.id)
          }
          const message = { id: frame.id, method: frame.method, params: frame.params }
          if (this.waiter) {
            this.waiter.resolve(message)
            this.waiter = undefined
          } else {
            this.queuedBytes += line.length
            this.queue.push({ message, bytes: line.length })
            if (this.queue.length > MAX_QUEUED_MESSAGES || this.queuedBytes > CODEX_MESSAGE_LIMIT)
              throw new Error('Codex app-server exceeded the event queue limit.')
          }
        } else {
          const pending = frame.id === undefined ? undefined : this.pending.get(frame.id)
          if (!pending || Object.hasOwn(frame, 'result') === Boolean(frame.error))
            throw new Error('Unexpected Codex app-server response.')
          this.pending.delete(frame.id!)
          clearTimeout(pending.timer)
          if (frame.error) pending.reject(new Error(frame.error.message))
          else pending.resolve(frame.result)
        }
      }
      if (this.buffer.length > CODEX_MESSAGE_LIMIT)
        throw new Error('Codex app-server message is too large.')
    } catch (error) {
      this.fail(
        error instanceof SyntaxError
          ? new Error('Codex app-server returned invalid JSON.')
          : new Error(errorMessage(error)),
      )
    }
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    this.waiter?.reject(error)
    this.waiter = undefined
    this.queue.length = 0
    this.buffer = Buffer.alloc(0)
    this.queuedBytes = 0
  }
}
