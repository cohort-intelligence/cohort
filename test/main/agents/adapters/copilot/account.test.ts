import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CopilotClient } from '@github/copilot-sdk'
import { temporaryDirectory } from '../../../../support/project'

const fixture = vi.hoisted(() => ({
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => []),
  forceStop: vi.fn(async () => {}),
  auth: vi.fn<CopilotClient['getAuthStatus']>(async () => ({ isAuthenticated: false })),
  models: vi.fn<CopilotClient['listModels']>(async () => []),
  createSession: vi.fn(),
}))
vi.mock('@github/copilot-sdk', () => ({
  RuntimeConnection: {
    forStdio: (options: { args?: string[] }) => options,
  },
  CopilotClient: class {
    start = fixture.start
    stop = fixture.stop
    forceStop = fixture.forceStop
    getAuthStatus = fixture.auth
    listModels = fixture.models
    createSession = fixture.createSession
  },
}))

import { CopilotAccount } from '../../../../../src/main/agents/adapters/copilot/account'

beforeEach(() => {
  vi.clearAllMocks()
  fixture.auth.mockResolvedValue({ isAuthenticated: false })
  fixture.stop.mockResolvedValue([])
  fixture.models.mockResolvedValue([])
  fixture.start.mockResolvedValue(undefined)
})

describe('Copilot native account', () => {
  it.each(['user', 'gh-cli'] as const)(
    'requires Connect before using %s and disconnects without touching the CLI session',
    async (authType) => {
      fixture.auth.mockResolvedValue({ isAuthenticated: true, authType })
      const directory = await temporaryDirectory()
      const signal = new AbortController().signal
      const account = () => new CopilotAccount(directory, () => ({}))

      await expect(account().check(signal)).resolves.toMatchObject({ status: 'disconnected' })
      expect(fixture.start).not.toHaveBeenCalled()
      await expect(account().login(signal)).resolves.toMatchObject({ status: 'ready' })
      await expect(account().check(signal)).resolves.toMatchObject({ status: 'ready' })
      expect(fixture.stop).toHaveBeenCalledTimes(2)
      await expect(account().logout(signal)).resolves.toMatchObject({ status: 'disconnected' })
      await expect(account().check(signal)).resolves.toMatchObject({ status: 'disconnected' })
      expect(fixture.start).toHaveBeenCalledTimes(2)
      expect(fixture.createSession).not.toHaveBeenCalled()
      await expect(account().login(signal)).resolves.toMatchObject({ status: 'ready' })
    },
  )

  it.each([undefined, 'env', 'token'] as const)(
    'does not connect or list models without a CLI login (%s)',
    async (authType) => {
      fixture.auth.mockResolvedValue({ isAuthenticated: authType !== undefined, authType })
      const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
      const signal = new AbortController().signal
      await expect(account.login(signal)).rejects.toMatchObject({
        message: 'Sign in with the GitHub Copilot CLI or gh.',
      })
      await expect(account.check(signal)).resolves.toMatchObject({ status: 'disconnected' })
      expect(fixture.models).not.toHaveBeenCalled()
      expect(fixture.start).toHaveBeenCalledOnce()
      expect(fixture.stop).toHaveBeenCalledOnce()
    },
  )

  it('does not persist an interrupted connection and drains the SDK client', async () => {
    fixture.auth.mockResolvedValue({ isAuthenticated: true, authType: 'gh-cli' })
    let finish!: () => void
    fixture.start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    fixture.forceStop.mockImplementationOnce(async () => finish())
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    const abort = new AbortController()
    const rejected = expect(account.login(abort.signal)).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    abort.abort()
    await rejected
    expect(fixture.forceStop).toHaveBeenCalledOnce()
    await expect(account.check(new AbortController().signal)).resolves.toMatchObject({
      status: 'disconnected',
    })
    expect(fixture.start).toHaveBeenCalledOnce()
  })

  it('reuses forced cleanup when graceful SDK shutdown fails', async () => {
    fixture.stop.mockRejectedValueOnce(new Error('Native stop failed'))
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    await expect(account.login(new AbortController().signal)).rejects.toThrow(
      'Sign in with the GitHub Copilot CLI or gh.',
    )
    expect(fixture.forceStop).toHaveBeenCalledOnce()
  })
})
