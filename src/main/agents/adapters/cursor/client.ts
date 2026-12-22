import { spawn } from 'node:child_process'
import { projectDiscovery } from './discovery'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { providerProcessEnvironment } from '../../../providers/environment'
import { terminateProcessTree } from '../../../process-tree'
import { InterruptedRun } from '../../runtime/errors'
import { runtimeEnvironment } from '../../runtime/environment'
import {
  cursorMessage,
  type CursorMessage,
  type CursorCall,
  type CursorRequest,
  type CursorReply,
  type CursorToolResult,
} from './protocol'

const worker = join(
  dirname(fileURLToPath(import.meta.url)),
  import.meta.url.endsWith('.ts') ? 'worker.ts' : 'cursor-worker.js',
)
const failures = {
  auth: 'Cursor authentication failed. Sign in again or check the selected API key.',
  quota: 'Cursor reached its usage limit. Check your plan or retry later.',
  network: 'Could not reach Cursor. Check the network and retry.',
  model: 'The selected model is unavailable. Refresh the Cursor model list.',
  setup: 'Could not connect to Cursor. Check your account and try again.',
  run: 'Cursor could not complete this request. Check your account and selected model.',
}

interface CursorOptions {
  signal: AbortSignal
  project?: string
  environment?: Record<string, string>
  openUrl?(url: string): Promise<void>
  delta?(text: string, thinking: boolean): void
  call?(call: CursorCall): Promise<CursorToolResult>
  closeTools?(): void
}

type Response = Extract<CursorMessage, { type: 'catalogue' | 'login' | 'done' }>

export async function cursorRequest(
  directory: string,
  request: CursorRequest,
  options: CursorOptions,
  entry = worker,
): Promise<Response> {
  const { signal } = options
  if (signal.aborted) throw new InterruptedRun()
  if (JSON.stringify(request).length > 20_000_000)
    throw new Error('The Cursor request exceeds the input limit.')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const scratch = await mkdtemp(join(directory, 'session-'))
  try {
    const home = join(scratch, 'home')
    const cwd = join(scratch, 'workspace')
    const temp = join(scratch, 'temp')
    await Promise.all([cwd, temp, home].map((path) => mkdir(path, { mode: 0o700 })))
    if (signal.aborted) throw new InterruptedRun()
    const discover =
      request.type === 'run' && request.discoverProjectInstructions && options.project
        ? await projectDiscovery(options.project, signal)
        : undefined
    signal.throwIfAborted()
    const env = providerProcessEnvironment(runtimeEnvironment(), options.environment)
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TMP: temp,
      TEMP: temp,
      TMPDIR: temp,
      ELECTRON_RUN_AS_NODE: '1',
    })
    const child = spawn(process.execPath, [entry], {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    // IPC is the only open channel. A parent disconnect can omit 'close' on Windows.
    const closed = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.once('error', () => {
        if (!child.pid) resolve()
      })
    })
    let stopped = false
    try {
      return await new Promise<Response>((resolve, reject) => {
        const abort = () => reject(new InterruptedRun())
        signal.addEventListener('abort', abort, { once: true })
        void closed.then(() => signal.removeEventListener('abort', abort))
        const failed = () =>
          reject(new Error('The Cursor worker stopped unexpectedly. Verify the SDK installation.'))
        child.on('error', failed)
        child.once('exit', failed)
        const send = (message: CursorRequest | CursorReply) => {
          if (!stopped && !signal.aborted)
            child.send(message, (error) => {
              if (error) failed()
            })
        }
        let loginOpened = false
        let output = 0
        child.on('message', (raw: unknown) => {
          if (stopped || signal.aborted) return
          try {
            const parsed = cursorMessage.safeParse(raw)
            if (!parsed.success) throw new Error('Invalid Cursor worker response.')
            const event = parsed.data
            switch (event.type) {
              case 'error':
                throw event.reason === 'cancelled'
                  ? new InterruptedRun()
                  : new Error(failures[event.reason])
              case 'login-url':
                if (request.type !== 'login' || !options.openUrl || loginOpened) return failed()
                loginOpened = true
                void options.openUrl(event.url).catch(reject)
                return
              case 'delta':
                if (request.type !== 'run') return failed()
                output += event.text.length
                if (output > 2_097_152)
                  throw new Error('The Cursor response exceeded the output limit.')
                options.delta?.(event.text, event.thinking)
                return
              case 'discovery':
                if (!discover) return failed()
                void discover(event)
                  .then((result) => send({ type: 'discovery-result', id: event.id, result }))
                  .catch(reject)
                return
              case 'call':
                if (request.type !== 'run' || !options.call) return failed()
                void options
                  .call(event)
                  .then((result) => send({ type: 'result', id: event.id, result }))
                  .catch(reject)
                return
              default:
                if (event.type !== (request.type === 'run' ? 'done' : request.type)) return failed()
                stopped = true
                resolve(event)
            }
          } catch (error) {
            stopped = true
            reject(error)
          }
        })
        send(request)
      })
    } finally {
      stopped = true
      options.closeTools?.()
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        if (child.connected) child.disconnect()
        // A pending SDK request can keep the event loop alive after cancellation.
        if (
          !(await Promise.race([
            closed.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 500).unref()),
          ]))
        )
          await terminateProcessTree(child)
      }
      await closed
    }
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 })
  }
}
