import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { callbacks, createTestRuntime, sdk, setup } from './test-support'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import { CopilotAccount } from '../../../../../src/main/agents/adapters/copilot/account'

describe('Copilot adapter lifecycle', () => {
  it('blocks native runs after disconnect even with a warm session and valid gh login', async () => {
    const { harness, context, runtimeDirectory } = await setup()
    const account = new CopilotAccount(join(runtimeDirectory, 'account'), () => ({}))
    const signal = new AbortController().signal
    sdk.authType = 'gh-cli'
    try {
      await harness.run(context, 'Before disconnect', [], callbacks())
      const before = [...sdk.prompts]
      await account.logout(signal)
      await expect(harness.run(context, 'While disconnected', [], callbacks())).rejects.toThrow(
        'Connect GitHub Copilot',
      )
      expect(sdk.prompts).toEqual(before)
      expect(sdk.clients).toHaveLength(1)
      await harness.resetAccount('copilot')
      expect(sdk.stop).toHaveBeenCalledOnce()
      await account.login(signal)
      await harness.run(context, 'After Connect', [], callbacks())
      expect(sdk.configs).toHaveLength(2)
      expect(sdk.prompts).toHaveLength(before.length + 1)
      expect(sdk.prompts.at(-1)).toContain('After Connect')
    } finally {
      await harness.stop()
    }
  })

  it('runs BYOK in fresh clients before and after disconnecting the native account', async () => {
    const directory = await temporaryDirectory()
    const runtimeDirectory = await temporaryDirectory()
    const runtime = createTestRuntime(runtimeDirectory)
    const account = new CopilotAccount(join(runtimeDirectory, 'account'), () => ({}))
    const native = agentRequest({ directory })
    const byok = {
      ...native,
      key: 'byok',
      agent: {
        ...native.agent,
        provider: {
          type: 'openai' as const,
          baseUrl: 'https://fixture.invalid/v1',
          wireApi: 'completions' as const,
        },
        apiKey: 'synthetic-byok-key',
      },
    }
    try {
      await runtime.invoke(native)
      await runtime.invoke(byok)
      expect(sdk.stop).toHaveBeenCalledOnce()
      await runtime.resetAccount()
      expect(sdk.stop).toHaveBeenCalledTimes(2)
      await account.logout(new AbortController().signal)
      await runtime.invoke(byok)
      expect(sdk.configs).toHaveLength(3)
      expect(sdk.clients.map(({ useLoggedInUser }) => useLoggedInUser)).toEqual([
        true,
        false,
        false,
      ])
      expect(sdk.clients[2]!.env?.HOME).not.toBe(sdk.clients[1]!.env?.HOME)
      expect(sdk.stop).toHaveBeenCalledTimes(3)
      await expect(runtime.invoke(native)).rejects.toThrow('Connect GitHub Copilot')
    } finally {
      await runtime.stop()
    }
  })

  it('rejects native session errors without waiting for idle and releases the invocation', async () => {
    const { harness, context } = await setup()
    const current = callbacks()
    sdk.autoIdle = false
    sdk.send = async () => {
      sdk.listener?.({
        id: 'failure',
        parentId: null,
        timestamp: new Date().toISOString(),
        type: 'session.error',
        data: { errorType: 'runtime', message: 'Native runtime failed' },
      })
    }
    await expect(harness.run(context, 'Fail visibly', [], current)).rejects.toThrow(
      'Native runtime failed',
    )
    expect(current.event).toHaveBeenCalledWith({
      type: 'error',
      message: 'Native runtime failed',
    })
    expect(sdk.abort).toHaveBeenCalledOnce()
    expect(current.releaseApprovals).toHaveBeenCalled()
    expect(sdk.listener).toBeUndefined()
    sdk.send = undefined
    sdk.autoIdle = true
    await harness.run(context, 'Try another turn', [], callbacks())
    await harness.stop()
  })

  it.each(['abort', 'stop'])(
    'settles an active turn on %s without requiring an SDK idle event',
    async (action) => {
      const { harness, context } = await setup()
      const current = callbacks()
      sdk.autoIdle = false
      const run = harness.run(context, 'Wait indefinitely', [], current)
      const stopped = expect(run).rejects.toThrow('Stopped by the user.')
      await vi.waitFor(() => expect(sdk.prompts).toHaveLength(1))
      if (action === 'abort') await harness.abort(context.key)
      else await harness.stop()
      await stopped
      expect(current.releaseApprovals).toHaveBeenCalled()
      expect(sdk.listener).toBeUndefined()
      sdk.autoIdle = true
      await harness.run(context, 'Run after stopping', [], callbacks())
      await harness.stop()
    },
  )

  it('interrupts a turn even if the SDK has not acknowledged the send', async () => {
    const { harness, context } = await setup()
    let acknowledge!: () => void
    sdk.send = () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve
      })
    const run = harness.run(context, 'Send slowly', [], callbacks())
    const stopped = expect(run).rejects.toThrow('Stopped by the user.')
    await vi.waitFor(() => expect(acknowledge).toBeTypeOf('function'))
    await harness.abort(context.key)
    await stopped
    acknowledge()
    sdk.send = undefined
    await harness.run(context, 'Run after cancellation', [], callbacks())
    await harness.stop()
  })

  it('reserves project/member ownership before asynchronous SDK startup and releases it on cancellation', async () => {
    const { harness, context } = await setup()
    let release!: () => void
    sdk.start = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    const first = harness.run(context, 'one', [], callbacks())
    const interrupted = expect(first).rejects.toThrow(/Stopped/)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await expect(
      harness.run({ ...context, key: 'different-topic' }, 'two', [], callbacks()),
    ).rejects.toThrow(/Agent already/)
    await harness.abort(context.key)
    await expect(
      harness.run({ ...context, key: 'different-topic' }, 'three', [], callbacks()),
    ).rejects.toThrow(/Agent already/)
    release()
    await interrupted
    sdk.start = undefined
    await harness.run({ ...context, key: 'different-topic' }, 'after cancellation', [], callbacks())
    await harness.stop()
  })

  it('awaits SDK shutdown after authentication failure', async () => {
    const { harness } = await setup()
    sdk.authenticated = false
    let finishStop!: () => void
    let completed = false
    sdk.stop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStop = () => resolve([])
        }),
    )
    const connection = harness.connect()
    const rejected = expect(connection).rejects.toThrow('Sign in with the GitHub Copilot CLI or gh')
    void connection.catch(() => {
      completed = true
    })
    await vi.waitFor(() => expect(sdk.stop).toHaveBeenCalledOnce())
    expect(completed).toBe(false)
    finishStop()
    await rejected
    expect(sdk.stop).toHaveBeenCalledOnce()
    await harness.stop()
    expect(sdk.stop).toHaveBeenCalledOnce()
  })

  it('does not complete harness shutdown before the owned SDK runtime stops', async () => {
    const { harness } = await setup()
    await harness.connect()
    let finishStop!: () => void
    let completed = false
    sdk.stop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStop = () => resolve([])
        }),
    )
    const stopping = harness.stop()
    expect(harness.stop()).toBe(stopping)
    void stopping.then(() => {
      completed = true
    })
    await vi.waitFor(() => expect(sdk.stop).toHaveBeenCalledOnce())
    expect(completed).toBe(false)
    finishStop()
    await stopping
    expect(completed).toBe(true)
  })

  it.each(['returned', 'thrown'])(
    'recovers %s disposed-connection shutdown failures after forced cleanup',
    async (kind) => {
      const { harness, runtimeDirectory } = await setup()
      await harness.connect()
      const failure = new Error(
        'Failed to gracefully shut down runtime: Pending response rejected since connection got disposed',
      )
      if (kind === 'returned') sdk.stop.mockResolvedValueOnce([failure])
      else sdk.stop.mockRejectedValueOnce(failure)
      await expect(harness.stop()).resolves.toBeUndefined()
      expect(sdk.forceStop).toHaveBeenCalledOnce()
      const diagnostic = await readFile(
        join(runtimeDirectory, 'account', 'diagnostics.log'),
        'utf8',
      )
      expect(diagnostic).toContain('forced cleanup completed')
      expect(diagnostic).toContain(failure.message)
      await harness.stop()
      expect(sdk.stop).toHaveBeenCalledOnce()
    },
  )

  it('retains the owned client when forced shutdown fails so stopping can be retried', async () => {
    const { harness } = await setup()
    await harness.connect()
    sdk.stop.mockResolvedValueOnce([new Error('connection got disposed')])
    sdk.forceStop.mockRejectedValueOnce(new Error('runtime is still running'))
    await expect(harness.stop()).rejects.toThrow(
      'connection got disposed\nForced SDK shutdown failed: runtime is still running',
    )
    await expect(harness.stop()).resolves.toBeUndefined()
    expect(sdk.stop).toHaveBeenCalledTimes(2)
    expect(sdk.clients).toHaveLength(1)
  })

  it('retains an unsuccessful startup cleanup for the subsequent shutdown retry', async () => {
    const { harness } = await setup()
    sdk.authenticated = false
    sdk.stop.mockResolvedValueOnce([new Error('connection got disposed')])
    sdk.forceStop.mockRejectedValueOnce(new Error('runtime is still running'))
    await expect(harness.connect()).rejects.toThrow(
      /Sign in with the GitHub Copilot CLI or gh.*\nShutdown failed:/,
    )
    await expect(harness.stop()).resolves.toBeUndefined()
    expect(sdk.stop).toHaveBeenCalledTimes(2)
  })
})
