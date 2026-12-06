import * as childProcess from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeProjectCheck } from '../../../src/main/projects/check-executor'
import { hasErrorCode } from '../../../src/main/projects/project-files'
import { temporaryDirectory, testGit } from '../../support/project'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

afterEach(() => vi.restoreAllMocks())

async function fixture(script: string): Promise<string> {
  const root = await temporaryDirectory()
  await testGit(root, 'init', '--quiet')
  await writeFile(join(root, 'check.cjs'), script)
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { check: 'node check.cjs' } }),
  )
  return root
}

describe('real project checks', () => {
  it('captures actual output and nonzero exit status without declaring success', async () => {
    const root = await fixture(
      'console.log("observed output"); console.error("blocking failure"); process.exit(7)',
    )
    const result = await executeProjectCheck(root, 'check', {
      signal: new AbortController().signal,
      cacheDirectory: join(await temporaryDirectory(), 'npm-cache'),
    })
    expect(result.status).toBe('failed')
    expect(result.exitCode).toBe(7)
    expect(result.stdout).toContain('observed output')
    expect(result.stderr).toContain('blocking failure')
  })

  it('terminates an approved check on cancellation and records interruption', async () => {
    const root = await fixture('console.log("started"); setInterval(() => {}, 1000)')
    const abort = new AbortController()
    const result = await executeProjectCheck(root, 'check', {
      signal: abort.signal,
      cacheDirectory: join(await temporaryDirectory(), 'npm-cache'),
      onOutput: (output) => {
        if (output.includes('started')) abort.abort()
      },
    })
    expect(result.status).toBe('interrupted')
    expect(result.output).toContain('Stopped by the user.')
  })

  it.skipIf(process.platform === 'win32')(
    'terminates descendants retaining output after the npm process has already exited',
    async () => {
      const root = await fixture(`
        const { spawn } = require('node:child_process');
        const child = spawn(process.execPath, [
          '-e', "console.log('check-descendant:' + process.pid); setInterval(() => {}, 1000)",
        ], { stdio: ['ignore', process.stdout, process.stderr] });
        child.unref();
        process.exit(0);
      `)
      const { spawn } =
        await vi.importActual<typeof import('node:child_process')>('node:child_process')
      let leader: childProcess.ChildProcess | undefined
      vi.mocked(childProcess.spawn).mockImplementation((command, args, options) => {
        const child = spawn(command, args, options)
        leader = child
        return child
      })
      const abort = new AbortController()
      let descendant: number | undefined
      let settled = false
      const result = executeProjectCheck(root, 'check', {
        signal: abort.signal,
        cacheDirectory: join(await temporaryDirectory(), 'npm-cache'),
        onOutput: (output) => {
          const match = /check-descendant:(\d+)/.exec(output)
          if (match) descendant = Number(match[1])
        },
      })
      void result.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        },
      )
      try {
        await vi.waitFor(
          () => {
            expect(descendant).toBeDefined()
            expect(leader?.exitCode).toBe(0)
          },
          { timeout: 10_000 },
        )
        abort.abort()
        await vi.waitFor(() => expect(settled).toBe(true), { timeout: 5_000 })
        expect(await result).toMatchObject({ status: 'interrupted' })
      } finally {
        abort.abort()
        if (!settled && descendant !== undefined) {
          try {
            process.kill(descendant)
          } catch (error) {
            if (!hasErrorCode(error, 'ESRCH')) throw error
          }
        }
        await result
      }
    },
  )

  it('rejects unknown names and shell metacharacters before executing anything', async () => {
    const root = await fixture('console.log("should not execute")')
    const options = { signal: new AbortController().signal, cacheDirectory: root }
    await expect(executeProjectCheck(root, 'check && whoami', options)).rejects.toThrow(
      'Unsupported',
    )
    await expect(executeProjectCheck(root, 'missing', options)).rejects.toThrow(
      'Unknown project check',
    )
  })
})
