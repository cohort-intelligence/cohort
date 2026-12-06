import { describe, expect, it, vi } from 'vitest'
import { accountCommand } from '../../../../src/main/agents/runtime/account-command'
import { InterruptedRun } from '../../../../src/main/agents/runtime/errors'
import { temporaryDirectory } from '../../../support/project'

describe('native account subprocess', () => {
  it('returns bounded status output and preserves logged-out exit codes', async () => {
    const result = await accountCommand(
      process.execPath,
      ['-e', 'process.stdout.write("logged out"); process.exitCode=1'],
      {
        cwd: await temporaryDirectory(),
        env: process.env,
        signal: new AbortController().signal,
      },
    )
    expect(result).toEqual({ code: 1, stdout: 'logged out' })
  })

  it('kills only its own account command and waits for it on cancellation', async () => {
    const output = vi.fn()
    const controller = new AbortController()
    const pending = accountCommand(
      process.execPath,
      ['-e', 'console.log("waiting"); setInterval(()=>{}, 1000)'],
      {
        cwd: await temporaryDirectory(),
        env: process.env,
        signal: controller.signal,
        output,
      },
    )
    await vi.waitFor(() => expect(output).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(InterruptedRun)
  })

  it('fails explicitly and closes the child on output overflow', async () => {
    await expect(
      accountCommand(
        process.execPath,
        ['-e', 'process.stdout.write("x".repeat(150000)); setInterval(()=>{}, 1000)'],
        {
          cwd: await temporaryDirectory(),
          env: process.env,
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow('output limit')
  })

  it('does not convert a missing native executable into a disconnected account', async () => {
    await expect(
      accountCommand('this-account-executable-does-not-exist', [], {
        cwd: await temporaryDirectory(),
        env: process.env,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('ENOENT')
  })
})
