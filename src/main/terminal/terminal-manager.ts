import { randomUUID } from 'node:crypto'
import { errorMessage } from '../../shared/contracts/errors'
import {
  TERMINAL_LIMITS,
  type TerminalEvent,
  type TerminalInfo,
  type TerminalSize,
} from '../../shared/terminal'
import type { WorkbenchContext, WorkbenchScope } from '../../shared/workbench'
import { pathIdentity } from '../projects/source-workspaces'
import { launchTerminal, type TerminalFactory, type TerminalProcess } from './native'

interface TerminalEntry {
  owner: number
  info: TerminalInfo
  process: TerminalProcess | null
  starting: Promise<TerminalInfo> | null
  closing: Promise<void> | null
  exited: Promise<void>
  resolveExit(): void
  didExit: boolean
  listeners: { dispose(): void }[]
  pending: Map<number, number>
  pendingBytes: number
  sequence: number
  acknowledged: number
  paused: boolean
  failure: string | null
}

interface Options {
  resolve(scope: WorkbenchScope): Promise<WorkbenchContext>
  emit(owner: number, event: TerminalEvent): void
  report(message: string, error: unknown): void
  factory?: TerminalFactory
}

export function terminalChunks(data: string): string[] {
  const buffer = Buffer.from(data, 'utf8')
  const chunks: string[] = []
  for (let start = 0; start < buffer.length; ) {
    let end = Math.min(start + TERMINAL_LIMITS.chunkBytes, buffer.length)
    if (end < buffer.length) {
      while ((buffer[end]! & 0xc0) === 0x80) end--
    }
    chunks.push(buffer.subarray(start, end).toString('utf8'))
    start = end
  }
  return chunks
}

export class TerminalManager {
  private readonly entries = new Map<string, TerminalEntry>()
  private readonly preparing = new Map<string, Promise<TerminalInfo>>()
  private readonly blockedOwners = new Set<number>()
  private readonly retired = new Map<string, { owner: number; sequence: number }>()
  private shuttingDown = false

  constructor(private readonly options: Options) {}

  private usable(owner: number): void {
    if (this.shuttingDown || this.blockedOwners.has(owner))
      throw new Error('This terminal connection is closing. Reload the workspace to reconnect.')
  }

  private entry(owner: number, id: string): TerminalEntry {
    this.usable(owner)
    const entry = this.entries.get(id)
    if (!entry || entry.owner !== owner)
      throw new Error('This terminal is no longer available. Open a new Terminal tab.')
    return entry
  }

  private publish(entry: TerminalEntry): TerminalInfo {
    const info = structuredClone(entry.info)
    this.options.emit(entry.owner, { type: 'state', terminal: info })
    return info
  }

  private live(entry: TerminalEntry): boolean {
    return Boolean(entry.starting || entry.process || entry.closing)
  }

  runningCount(owner?: number): number {
    return [...this.entries.values()].filter(
      (entry) => (owner === undefined || entry.owner === owner) && this.live(entry),
    ).length
  }

  hasDirectory(directory: string): boolean {
    return [...this.entries.values()].some(
      (entry) =>
        this.live(entry) && pathIdentity(entry.info.context.directory) === pathIdentity(directory),
    )
  }

  prepare(owner: number, scope: WorkbenchScope, tabId: string): Promise<TerminalInfo> {
    this.usable(owner)
    const key = `${owner}:${scope.projectId}:${scope.directoryKey}:${scope.sourceId}:${tabId}`
    const existing = this.preparing.get(key)
    if (existing) return existing
    const promise = this.prepareEntry(owner, scope, tabId).finally(() => {
      this.preparing.delete(key)
    })
    this.preparing.set(key, promise)
    return promise
  }

  private async prepareEntry(
    owner: number,
    scope: WorkbenchScope,
    tabId: string,
  ): Promise<TerminalInfo> {
    const context = await this.options.resolve(scope)
    this.usable(owner)
    const previous = [...this.entries.values()].find(
      (entry) =>
        entry.owner === owner &&
        entry.info.tabId === tabId &&
        entry.info.context.scope.directoryKey === context.scope.directoryKey,
    )
    if (previous) {
      if (!this.live(previous) && previous.info.status === 'prepared') {
        previous.info.context = context
        return this.publish(previous)
      }
      return structuredClone(previous.info)
    }
    if ([...this.entries.values()].filter((entry) => entry.owner === owner).length >= 32)
      throw new Error('Close an unused Terminal tab before opening another (32 tabs maximum).')
    let resolveExit!: () => void
    const entry: TerminalEntry = {
      owner,
      info: {
        id: randomUUID(),
        tabId,
        context,
        status: 'prepared',
        pid: null,
        shell: null,
        exitCode: null,
        message: null,
      },
      process: null,
      starting: null,
      closing: null,
      exited: new Promise<void>((resolve) => {
        resolveExit = resolve
      }),
      resolveExit: () => resolveExit(),
      didExit: false,
      listeners: [],
      pending: new Map(),
      pendingBytes: 0,
      sequence: 0,
      acknowledged: 0,
      paused: false,
      failure: null,
    }
    this.entries.set(entry.info.id, entry)
    return this.publish(entry)
  }

  start(owner: number, id: string, size: TerminalSize): Promise<TerminalInfo> {
    const entry = this.entry(owner, id)
    if (entry.closing) return Promise.reject(new Error('Wait for this terminal to close.'))
    if (entry.starting) return entry.starting
    if (entry.info.status === 'running') return Promise.resolve(structuredClone(entry.info))
    if (entry.info.status !== 'prepared')
      return Promise.reject(new Error('This shell has ended. Use Restart to start a new shell.'))
    if (this.runningCount(owner) >= TERMINAL_LIMITS.sessions)
      return Promise.reject(
        new Error(
          'At most four terminals can run in this window. Close one before starting another.',
        ),
      )
    entry.info.status = 'starting'
    this.publish(entry)
    entry.starting = this.startEntry(entry, size).finally(() => {
      entry.starting = null
    })
    return entry.starting
  }

  private async startEntry(entry: TerminalEntry, size: TerminalSize): Promise<TerminalInfo> {
    try {
      const context = await this.options.resolve(entry.info.context.scope)
      this.usable(entry.owner)
      entry.info.context = context
      const launch = await (this.options.factory ?? launchTerminal)(context.directory, size)
      entry.process = launch.process
      entry.info.pid = launch.process.pid
      entry.info.shell = launch.shell
      entry.listeners.push(
        launch.process.onData((data) => this.output(entry, data)),
        launch.process.onExit(({ exitCode }) => {
          if (entry.didExit) return
          const closing = entry.info.status === 'closing' || entry.closing !== null
          entry.didExit = true
          entry.info.pid = null
          entry.info.exitCode = exitCode
          entry.resolveExit()
          if (!closing) this.autoClose(entry)
        }),
      )
      if (!entry.didExit && !entry.closing) entry.info.status = 'running'
      return this.publish(entry)
    } catch (error) {
      entry.info.status = 'failed'
      entry.info.message = errorMessage(error)
      if (!entry.process) {
        entry.didExit = true
        entry.resolveExit()
      }
      this.publish(entry)
      throw error
    }
  }

  private autoClose(entry: TerminalEntry): void {
    void this.closeEntry(entry).then(
      () =>
        this.options.emit(entry.owner, {
          type: 'state',
          terminal: {
            ...structuredClone(entry.info),
            status: 'exited',
            pid: null,
            message: entry.failure,
          },
        }),
      (error: unknown) =>
        this.options.report('Terminal could not be automatically closed after exit.', error),
    )
  }

  private output(entry: TerminalEntry, data: string): void {
    if (!data || entry.didExit || entry.closing || entry.failure) return
    const bytes = Buffer.byteLength(data, 'utf8')
    if (entry.pendingBytes + bytes > TERMINAL_LIMITS.pendingBytes) {
      entry.failure =
        'Terminal output exceeded the 1 MiB pending limit. Further output cannot be delivered safely; this shell must close before restarting.'
      entry.info.message = entry.failure
      this.publish(entry)
      this.autoClose(entry)
      return
    }
    for (const chunk of terminalChunks(data)) {
      const sequence = ++entry.sequence
      const size = Buffer.byteLength(chunk, 'utf8')
      entry.pending.set(sequence, size)
      entry.pendingBytes += size
      this.options.emit(entry.owner, { type: 'data', id: entry.info.id, sequence, data: chunk })
    }
    if (!entry.paused && entry.pendingBytes >= TERMINAL_LIMITS.pauseBytes) {
      entry.process!.pause()
      entry.paused = true
    }
  }

  acknowledge(owner: number, id: string, sequence: number): void {
    this.usable(owner)
    const retired = this.retired.get(id)
    if (retired) {
      if (retired.owner !== owner || sequence < 1 || sequence > retired.sequence)
        throw new Error('Invalid terminal output acknowledgement.')
      return
    }
    const entry = this.entry(owner, id)
    if (sequence <= entry.acknowledged) return
    if (!entry.pending.has(sequence)) throw new Error('Invalid terminal output acknowledgement.')
    for (const [pending, bytes] of entry.pending) {
      if (pending > sequence) break
      entry.pending.delete(pending)
      entry.pendingBytes -= bytes
    }
    entry.acknowledged = sequence
    if (entry.paused && entry.pendingBytes <= TERMINAL_LIMITS.resumeBytes) {
      if (!entry.didExit && !entry.closing) entry.process!.resume()
      entry.paused = false
    }
  }

  write(owner: number, id: string, data: string): void {
    const entry = this.entry(owner, id)
    if (!entry.process || entry.didExit || entry.closing || entry.failure)
      throw new Error('This terminal is not running. Use Start or Restart.')
    if (Buffer.byteLength(data, 'utf8') > TERMINAL_LIMITS.chunkBytes)
      throw new Error('Terminal input is limited to 64 KiB per message.')
    entry.process.write(data)
  }

  resize(owner: number, id: string, size: TerminalSize): void {
    const entry = this.entry(owner, id)
    if (!entry.process || entry.didExit || entry.closing) return
    entry.process.resize(size.columns, size.rows)
  }

  close(owner: number, id: string): Promise<void> {
    this.usable(owner)
    const entry = this.entries.get(id)
    if (!entry) return Promise.resolve()
    if (entry.owner !== owner) throw new Error('This terminal belongs to another window.')
    return this.closeEntry(entry)
  }

  private closeEntry(entry: TerminalEntry): Promise<void> {
    if (entry.closing) return entry.closing
    entry.info.status = 'closing'
    this.publish(entry)
    entry.closing = (async () => {
      if (entry.starting)
        await entry.starting.catch((error: unknown) => {
          if (entry.process) throw error
        })
      if (entry.process) {
        await entry.process.stop()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            entry.exited,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () => reject(new Error('Terminal did not exit. Retry Close before quitting.')),
                TERMINAL_LIMITS.closeTimeoutMs,
              )
            }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }
      for (const listener of entry.listeners) listener.dispose()
      entry.pending.clear()
      entry.pendingBytes = 0
      this.retired.set(entry.info.id, { owner: entry.owner, sequence: entry.sequence })
      if (this.retired.size > 128) this.retired.delete(this.retired.keys().next().value!)
      this.entries.delete(entry.info.id)
    })().catch((error: unknown) => {
      entry.closing = null
      entry.info.status = 'failed'
      entry.info.message = `Terminal cleanup failed: ${errorMessage(error)}`
      this.publish(entry)
      throw error
    })
    return entry.closing
  }

  async closeOwner(owner: number): Promise<void> {
    this.blockedOwners.add(owner)
    const results = await Promise.allSettled(
      [...this.entries.values()]
        .filter((entry) => entry.owner === owner)
        .map((entry) => this.closeEntry(entry)),
    )
    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        'One or more terminals could not be stopped.',
      )
  }

  allowOwner(owner: number): void {
    if (!this.blockedOwners.has(owner)) return
    if ([...this.entries.values()].some((entry) => entry.owner === owner && this.live(entry)))
      throw new Error('Previous terminals are still stopping. Reload after cleanup finishes.')
    this.blockedOwners.delete(owner)
  }

  info(owner: number, id: string): TerminalInfo {
    return structuredClone(this.entry(owner, id).info)
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    const owners = new Set([...this.entries.values()].map((entry) => entry.owner))
    const results = await Promise.allSettled([...owners].map((owner) => this.closeOwner(owner)))
    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        'Terminal shutdown failed. Retry Quit.',
      )
  }
}
