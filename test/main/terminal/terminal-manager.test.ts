import { describe, expect, it, vi } from 'vitest'
import { TerminalManager, terminalChunks } from '../../../src/main/terminal/terminal-manager'
import type { TerminalProcess } from '../../../src/main/terminal/native'
import { TERMINAL_LIMITS, type TerminalEvent } from '../../../src/shared/terminal'
import type { WorkbenchContext } from '../../../src/shared/workbench'

class FakeTerminal implements TerminalProcess {
  pid = 1234
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number }) => void>()
  write = vi.fn<(data: string) => void>()
  resize = vi.fn<(columns: number, rows: number) => void>()
  pause = vi.fn()
  resume = vi.fn()
  stop = vi.fn(async () => this.exit(0))

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener)
    return {
      dispose: () => {
        this.dataListeners.delete(listener)
      },
    }
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.add(listener)
    return {
      dispose: () => {
        this.exitListeners.delete(listener)
      },
    }
  }
  data(data: string): void {
    for (const listener of this.dataListeners) listener(data)
  }
  exit(exitCode: number): void {
    for (const listener of this.exitListeners) listener({ exitCode })
  }
}

const context: WorkbenchContext = {
  scope: { projectId: 'project', directoryKey: 'canonical-directory', sourceId: 'source-version' },
  directory: 'Q:\\project',
}
const size = { columns: 80, rows: 24 }

function fixture() {
  const processes: FakeTerminal[] = []
  const events: TerminalEvent[] = []
  const resolve = vi.fn(async (scope: WorkbenchContext['scope']) => ({
    ...context,
    scope,
    directory:
      scope.directoryKey === context.scope.directoryKey
        ? context.directory
        : `Q:\\${scope.directoryKey}`,
  }))
  const factory = vi.fn(async () => {
    const process = new FakeTerminal()
    process.pid += processes.length
    processes.push(process)
    return { process, shell: 'PowerShell' }
  })
  const report = vi.fn()
  const emit = vi.fn((_owner: number, event: TerminalEvent) => events.push(event))
  const manager = new TerminalManager({ resolve, factory, report, emit })
  return { manager, processes, events, resolve, factory, report, emit }
}

describe('owned terminal lifecycle', () => {
  it('does not coalesce preparation requests for different expected source versions', async () => {
    const f = fixture()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    f.resolve.mockImplementationOnce(async () => {
      await blocked
      throw new Error('The source workspace changed.')
    })
    const stale = expect(f.manager.prepare(1, context.scope, 'terminal-tab')).rejects.toThrow(
      'The source workspace changed.',
    )
    const scope = { ...context.scope, sourceId: 'refreshed-head' }
    const current = f.manager.prepare(1, scope, 'terminal-tab')
    release()
    await stale
    await expect(current).resolves.toMatchObject({ status: 'prepared', context: { scope } })
    expect(f.resolve).toHaveBeenCalledTimes(2)
    expect(f.factory).not.toHaveBeenCalled()
  })

  it('publishes a refreshed prepared context without spawning and starts against the current source', async () => {
    const f = fixture()
    let current = structuredClone(context)
    f.resolve.mockImplementation(async (scope) => {
      if (scope.sourceId !== current.scope.sourceId)
        throw new Error('The source workspace changed.')
      return current
    })
    const prepared = await f.manager.prepare(1, current.scope, 'terminal-tab')
    current = { ...current, scope: { ...current.scope, sourceId: 'refreshed-head' } }
    const refreshed = await f.manager.prepare(1, current.scope, 'terminal-tab')
    expect(refreshed.id).toBe(prepared.id)
    expect(refreshed.status).toBe('prepared')
    expect(f.factory).not.toHaveBeenCalled()
    expect(f.events.at(-1)).toMatchObject({
      type: 'state',
      terminal: { id: prepared.id, context: current },
    })
    await expect(f.manager.start(1, prepared.id, size)).resolves.toMatchObject({
      status: 'running',
      context: current,
    })
    expect(f.factory).toHaveBeenCalledOnce()
  })

  it('automatically releases native resources before publishing natural exit', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.data('Final output')
    f.processes[0]!.exit(0)
    await vi.waitFor(() =>
      expect(() => f.manager.info(1, terminal.id)).toThrow('no longer available'),
    )
    expect(f.events.at(-1)).toMatchObject({
      type: 'state',
      terminal: { id: terminal.id, tabId: 'terminal-tab', status: 'exited', exitCode: 0 },
    })
    expect(f.processes[0]!.stop).toHaveBeenCalledOnce()
    expect(f.manager.runningCount()).toBe(0)
    expect(() => f.manager.acknowledge(1, terminal.id, 1)).not.toThrow()
  })

  it('accepts parser acknowledgements arriving after close without accepting foreign or future output', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.data('Final output')
    await f.manager.close(1, terminal.id)
    expect(() => f.manager.acknowledge(1, terminal.id, 1)).not.toThrow()
    expect(() => f.manager.acknowledge(2, terminal.id, 1)).toThrow('Invalid')
    expect(() => f.manager.acknowledge(1, terminal.id, 2)).toThrow('Invalid')
    expect(() => f.manager.acknowledge(1, 'unknown', 1)).toThrow('no longer available')
  })

  it('does not republish a running session when its shell exits during startup', async () => {
    const f = fixture()
    f.factory.mockImplementationOnce(async () => {
      const process = new FakeTerminal()
      vi.spyOn(process, 'onExit').mockImplementation((listener) => {
        listener({ exitCode: 0 })
        return { dispose: vi.fn() }
      })
      f.processes.push(process)
      return { process, shell: 'PowerShell' }
    })
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    await vi.waitFor(() =>
      expect(() => f.manager.info(1, terminal.id)).toThrow('no longer available'),
    )
    expect(f.events).not.toContainEqual(
      expect.objectContaining({
        type: 'state',
        terminal: expect.objectContaining({ status: 'running' }),
      }),
    )
    expect(f.events.at(-1)).toMatchObject({
      type: 'state',
      terminal: { status: 'exited', exitCode: 0 },
    })
    expect(f.processes[0]!.stop).toHaveBeenCalledOnce()
  })

  it('prepares without spawning and deduplicates concurrent prepare and start calls', async () => {
    const f = fixture()
    const [left, right] = await Promise.all([
      f.manager.prepare(1, context.scope, 'terminal-tab'),
      f.manager.prepare(1, context.scope, 'terminal-tab'),
    ])
    expect(left).toEqual(right)
    expect(left).toMatchObject({ status: 'prepared', pid: null })
    expect(f.factory).not.toHaveBeenCalled()
    const [started, repeated] = await Promise.all([
      f.manager.start(1, left.id, size),
      f.manager.start(1, left.id, size),
    ])
    expect(started).toEqual(repeated)
    expect(started).toMatchObject({ status: 'running', pid: 1234 })
    expect(f.factory).toHaveBeenCalledExactlyOnceWith(context.directory, size)
    await f.manager.close(1, left.id)
    await f.manager.close(1, left.id)
    expect(f.processes[0]!.stop).toHaveBeenCalledOnce()
  })

  it('keeps the same live process across source-version and project identity changes in a directory', async () => {
    const f = fixture()
    const first = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, first.id, size)
    const sameDirectory = await f.manager.prepare(
      1,
      {
        ...context.scope,
        sourceId: 'new-head',
        projectId: 'another-project-alias',
      },
      'terminal-tab',
    )
    expect(sameDirectory.id).toBe(first.id)
    expect(sameDirectory.pid).toBe(1234)
    expect(f.factory).toHaveBeenCalledOnce()
    expect(f.manager.hasDirectory(context.directory)).toBe(true)
    expect(f.manager.hasDirectory('Q:\\another-worktree')).toBe(false)
  })

  it('rejects foreign owners, invalid acknowledgements and oversize UTF-8 input', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    expect(() => f.manager.write(2, terminal.id, 'private')).toThrow('no longer available')
    expect(() => f.manager.close(2, terminal.id)).toThrow('another window')
    expect(() => f.manager.acknowledge(1, terminal.id, 999)).toThrow('Invalid')
    expect(() => f.manager.write(1, terminal.id, '界'.repeat(30_000))).toThrow('64 KiB')
    f.manager.write(1, terminal.id, '\x03')
    expect(f.processes[0]!.write).toHaveBeenCalledWith('\x03')
    expect(f.processes[0]!.stop).not.toHaveBeenCalled()
  })

  it('limits live sessions to four without evicting existing sessions', async () => {
    const f = fixture()
    const terminals = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        f.manager.prepare(
          1,
          { ...context.scope, directoryKey: `directory-${index}` },
          `terminal-${index}`,
        ),
      ),
    )
    await Promise.all(
      terminals.slice(0, 4).map((terminal) => f.manager.start(1, terminal.id, size)),
    )
    await expect(f.manager.start(1, terminals[4]!.id, size)).rejects.toThrow('At most four')
    expect(f.factory).toHaveBeenCalledTimes(4)
    expect(f.manager.runningCount(1)).toBe(4)
    expect(f.processes.every((process) => process.stop.mock.calls.length === 0)).toBe(true)
    const otherOwner = await f.manager.prepare(2, context.scope, 'terminal-tab')
    await f.manager.start(2, otherOwner.id, size)
    expect(f.manager.runningCount()).toBe(5)
  })

  it('revalidates the source immediately before spawning and surfaces startup failure', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    f.resolve.mockRejectedValueOnce(new Error('The selected source changed'))
    await expect(f.manager.start(1, terminal.id, size)).rejects.toThrow('source changed')
    expect(f.factory).not.toHaveBeenCalled()
    expect(f.manager.info(1, terminal.id)).toMatchObject({
      status: 'failed',
      message: 'The selected source changed',
    })
    await f.manager.close(1, terminal.id)
    expect(f.manager.runningCount()).toBe(0)
  })

  it('waits for native exit and retains failed cleanup for a retry', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.stop.mockRejectedValueOnce(new Error('Process cleanup denied'))
    await expect(f.manager.close(1, terminal.id)).rejects.toThrow('cleanup denied')
    expect(f.manager.runningCount()).toBe(1)
    expect(f.manager.hasDirectory(context.directory)).toBe(true)
    expect(f.manager.info(1, terminal.id)).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('cleanup denied'),
    })
    await f.manager.close(1, terminal.id)
    expect(f.manager.runningCount()).toBe(0)
    expect(f.processes[0]!.stop).toHaveBeenCalledTimes(2)
  })

  it('drains a start in flight on renderer destruction and prevents late prepares', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    let launch!: () => void
    const process = new FakeTerminal()
    f.factory.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        launch = resolve
      })
      return { process, shell: 'PowerShell' }
    })
    const starting = f.manager.start(1, terminal.id, size)
    await vi.waitFor(() => expect(f.factory).toHaveBeenCalledOnce())
    const closing = f.manager.closeOwner(1)
    expect(() => f.manager.prepare(1, context.scope, 'terminal-tab')).toThrow('closing')
    launch()
    await starting
    await closing
    expect(process.stop).toHaveBeenCalledOnce()
    expect(f.manager.runningCount()).toBe(0)
    f.manager.allowOwner(1)
    const restored = await f.manager.prepare(1, context.scope, 'terminal-tab')
    expect(restored.id).not.toBe(terminal.id)
    expect(restored.status).toBe('prepared')
    expect(f.factory).toHaveBeenCalledOnce()
  })

  it('opens independent sessions in one directory and only deduplicates the same tab', async () => {
    const f = fixture()
    const [left, right, repeated] = await Promise.all([
      f.manager.prepare(1, context.scope, 'left'),
      f.manager.prepare(1, context.scope, 'right'),
      f.manager.prepare(1, context.scope, 'left'),
    ])
    expect(left.id).toBe(repeated.id)
    expect(left.id).not.toBe(right.id)
    const [startedLeft, startedRight] = await Promise.all([
      f.manager.start(1, left.id, size),
      f.manager.start(1, right.id, size),
    ])
    expect(startedLeft.pid).not.toBe(startedRight.pid)
    await f.manager.close(1, left.id)
    expect(f.manager.info(1, right.id).status).toBe('running')
    expect(f.processes[1]!.stop).not.toHaveBeenCalled()
    expect(f.manager.hasDirectory(context.directory)).toBe(true)
    await f.manager.shutdown()
  })

  it('retains the directory lease and session slot until natural-exit cleanup completes', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    let finish!: () => void
    f.processes[0]!.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    f.processes[0]!.exit(7)
    expect(f.manager.hasDirectory(context.directory)).toBe(true)
    expect(f.manager.runningCount(1)).toBe(1)
    expect(
      f.events.some((event) => event.type === 'state' && event.terminal.status === 'exited'),
    ).toBe(false)
    finish()
    await vi.waitFor(() => expect(f.manager.runningCount(1)).toBe(0))
    expect(f.events.at(-1)).toMatchObject({
      type: 'state',
      terminal: { status: 'exited', exitCode: 7 },
    })
  })

  it('reports failed automatic cleanup and retains the entry for an explicit retry', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.stop.mockRejectedValueOnce(new Error('Native cleanup denied'))
    f.processes[0]!.exit(0)
    await vi.waitFor(() => expect(f.report).toHaveBeenCalledOnce())
    expect(f.manager.info(1, terminal.id)).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('Native cleanup denied'),
    })
    expect(f.manager.hasDirectory(context.directory)).toBe(true)
    await f.manager.close(1, terminal.id)
    expect(f.manager.runningCount()).toBe(0)
  })

  it('bounds prepared instances even when they share the same directory', async () => {
    const f = fixture()
    const prepared = await Promise.all(
      Array.from({ length: 32 }, (_, index) => f.manager.prepare(1, context.scope, `tab-${index}`)),
    )
    expect(new Set(prepared.map((terminal) => terminal.id)).size).toBe(32)
    await expect(f.manager.prepare(1, context.scope, 'overflow')).rejects.toThrow('32 tabs')
    await f.manager.close(1, prepared[0]!.id)
    await expect(f.manager.prepare(1, context.scope, 'overflow')).resolves.toMatchObject({
      status: 'prepared',
    })
    await f.manager.shutdown()
  })

  it('does not release shutdown until all owned processes stop and permits retry after a failure', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.stop.mockRejectedValueOnce(new Error('Try again'))
    await expect(f.manager.shutdown()).rejects.toThrow('shutdown failed')
    expect(f.manager.runningCount()).toBe(1)
    await f.manager.shutdown()
    expect(f.manager.runningCount()).toBe(0)
    expect(() => f.manager.prepare(1, context.scope, 'terminal-tab')).toThrow('closing')
  })
})

describe('terminal output back pressure', () => {
  it('preserves ordered UTF-8 text with chunks bounded by actual bytes', () => {
    const data = `start${'界🙂\r\n'.repeat(25_000)}end`
    const chunks = terminalChunks(data)
    expect(chunks.join('')).toBe(data)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(TERMINAL_LIMITS.chunkBytes)
      expect(chunk).not.toContain('\ufffd')
    }
  })

  it('pauses at 256 KiB and resumes only after processing acknowledgement reaches 64 KiB', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    const process = f.processes[0]!
    for (let index = 0; index < 4; index++) process.data('x'.repeat(64 * 1024))
    expect(process.pause).toHaveBeenCalledOnce()
    f.manager.acknowledge(1, terminal.id, 2)
    expect(process.resume).not.toHaveBeenCalled()
    f.manager.acknowledge(1, terminal.id, 3)
    expect(process.resume).toHaveBeenCalledOnce()
    f.manager.acknowledge(1, terminal.id, 3)
    expect(process.resume).toHaveBeenCalledOnce()
    const output = f.events.filter((event) => event.type === 'data')
    expect(output.map((event) => event.sequence)).toEqual([1, 2, 3, 4])
  })

  it('stops and explicitly reports overflow rather than dropping output silently', async () => {
    const f = fixture()
    const terminal = await f.manager.prepare(1, context.scope, 'terminal-tab')
    await f.manager.start(1, terminal.id, size)
    f.processes[0]!.data('x'.repeat(TERMINAL_LIMITS.pendingBytes + 1))
    await vi.waitFor(() => expect(f.manager.runningCount()).toBe(0))
    expect(f.processes[0]!.stop).toHaveBeenCalledOnce()
    expect(f.events).toContainEqual({
      type: 'state',
      terminal: expect.objectContaining({
        message: expect.stringContaining('1 MiB pending limit'),
      }),
    })
    expect(f.events.filter((event) => event.type === 'data')).toHaveLength(0)
    expect(f.report).not.toHaveBeenCalled()
  })
})
