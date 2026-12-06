import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { temporaryDirectory } from '../support/project'
import { protectOutput, writeDiagnostic } from '../../src/main/diagnostics'

describe('desktop output diagnostics', () => {
  it('persists errors without relying on a terminal', async () => {
    const directory = join(await temporaryDirectory(), 'logs')
    writeDiagnostic(directory, 'Shutdown failed.', new Error('runtime disconnected'))
    const path = join(directory, 'diagnostics.log')
    expect(await readFile(path, 'utf8')).toMatch(/Shutdown failed\.\nError: runtime disconnected/)
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it.each(['EIO', 'EPIPE'])(
    'handles asynchronous terminal write %s errors without recursion',
    async (code) => {
      const directory = await temporaryDirectory()
      const failure = Object.assign(new Error(`write ${code}`), { code })
      const stream = new Writable({
        write(_chunk, _encoding, callback) {
          callback(failure)
        },
      })
      const restore = protectOutput(stream, directory)
      try {
        const failed = new Promise<void>((resolve) => stream.once('error', () => resolve()))
        stream.write('Electron IPC error output')
        await failed
        expect(await readFile(join(directory, 'diagnostics.log'), 'utf8')).toContain(
          `write ${code}`,
        )
        expect(stream.destroyed).toBe(true)
      } finally {
        restore()
      }
      expect(stream.listenerCount('error')).toBe(0)
    },
  )

  it('does not swallow unrelated output errors', async () => {
    const stream = new Writable()
    const restore = protectOutput(stream, await temporaryDirectory())
    const failure = Object.assign(new Error('unexpected output error'), { code: 'EINVAL' })
    try {
      expect(() => stream.emit('error', failure)).toThrow(failure)
    } finally {
      restore()
      stream.destroy()
    }
  })
})
