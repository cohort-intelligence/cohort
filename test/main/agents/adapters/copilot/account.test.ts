import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CopilotClient, CopilotSession } from '@github/copilot-sdk'
import { temporaryDirectory } from '../../../../support/project'

const fixture = vi.hoisted(() => ({
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => []),
  forceStop: vi.fn(async () => {}),
  auth: vi.fn<CopilotClient['getAuthStatus']>(async () => ({ isAuthenticated: false })),
  models: vi.fn<CopilotClient['listModels']>(async () => []),
  begin: vi.fn<CopilotSession['rpc']['accounts']['login']['begin']>(),
  advance: vi.fn<CopilotSession['rpc']['accounts']['login']['advance']>(),
  set: vi.fn<CopilotSession['rpc']['accounts']['set']>(),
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
    async createSession() {
      return {
        rpc: {
          accounts: {
            set: fixture.set,
            login: { begin: fixture.begin, advance: fixture.advance },
          },
        },
      }
    }
  },
}))

import { CopilotAccount } from '../../../../../src/main/agents/adapters/copilot/account'

beforeEach(() => {
  vi.clearAllMocks()
  fixture.auth.mockResolvedValue({ isAuthenticated: false })
  fixture.stop.mockResolvedValue([])
  fixture.models.mockResolvedValue([])
  fixture.set.mockImplementation(async () => {
    fixture.auth.mockResolvedValue({ isAuthenticated: false })
    return { ok: true, moreUsers: false }
  })
})

describe('Copilot native account', () => {
  it('reuses native login after account-client shutdown and only loses it after explicit logout', async () => {
    fixture.auth.mockResolvedValue({ isAuthenticated: true })
    const directory = await temporaryDirectory()
    const first = new CopilotAccount(directory, () => ({}))
    await expect(first.check(new AbortController().signal)).resolves.toMatchObject({
      authenticated: true,
    })
    const reopened = new CopilotAccount(directory, () => ({}))
    await expect(reopened.check(new AbortController().signal)).resolves.toMatchObject({
      authenticated: true,
    })
    expect(fixture.stop).toHaveBeenCalledTimes(2)
    expect(fixture.set).not.toHaveBeenCalled()
    await reopened.logout(new AbortController().signal)
    await expect(
      new CopilotAccount(directory, () => ({})).check(new AbortController().signal),
    ).resolves.toMatchObject({ authenticated: false })
  })

  it('signs out only the active account through the credential-free accounts API and verifies logout', async () => {
    fixture.auth.mockResolvedValue({ isAuthenticated: true })
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    expect(await account.logout(new AbortController().signal)).toEqual({
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
      modelsError: null,
    })
    expect(fixture.set).toHaveBeenCalledExactlyOnceWith({ command: { kind: 'logout' } })
    expect(fixture.auth).toHaveBeenCalledTimes(2)
    expect(fixture.models).not.toHaveBeenCalled()
    expect(fixture.stop).toHaveBeenCalledOnce()
  })

  it('does not mutate credentials when already signed out', async () => {
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    await expect(account.logout(new AbortController().signal)).resolves.toMatchObject({
      authenticated: false,
    })
    expect(fixture.set).not.toHaveBeenCalled()
  })

  it.each(['rejected', 'not-applied', 'still-authenticated'] as const)(
    'reports %s logout and closes its own SDK client',
    async (result) => {
      fixture.auth.mockResolvedValue({ isAuthenticated: true })
      fixture.set.mockImplementation(async () => {
        if (result === 'rejected') throw new Error('Logout unavailable')
        return { ok: result !== 'not-applied', moreUsers: true }
      })
      const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
      await expect(account.logout(new AbortController().signal)).rejects.toThrow(
        result === 'rejected'
          ? 'Logout unavailable'
          : result === 'not-applied'
            ? 'did not apply'
            : 'another account',
      )
      expect(fixture.set).toHaveBeenCalledOnce()
      expect(fixture.stop).toHaveBeenCalledOnce()
    },
  )

  it('force-closes and drains an interrupted logout without reporting successful sign-out', async () => {
    fixture.auth.mockResolvedValue({ isAuthenticated: true })
    let finish!: () => void
    fixture.set.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true })
        }),
    )
    fixture.forceStop.mockImplementationOnce(async () => finish())
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    const abort = new AbortController()
    const pending = account.logout(abort.signal)
    const rejected = expect(pending).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    abort.abort()
    await rejected
    expect(fixture.forceStop).toHaveBeenCalledOnce()
  })

  it('does not present a running SDK as an authenticated model connection', async () => {
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    expect(await account.check(new AbortController().signal)).toEqual({
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
      modelsError: null,
    })
    expect(fixture.models).not.toHaveBeenCalled()
    expect(fixture.stop).toHaveBeenCalledOnce()
  })

  it('uses the SDK account login flow and verifies authentication after browser completion', async () => {
    fixture.begin.mockResolvedValue({
      flowId: 'selected',
      step: { kind: 'open-url', url: 'https://github.com/login/oauth/authorize?state=fixture' },
    })
    fixture.advance.mockImplementation(async () => {
      fixture.auth.mockResolvedValue({ isAuthenticated: true })
      return { kind: 'completed', result: { status: 'completed' } }
    })
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    const hint = vi.fn()
    const open = vi.fn(async () => {})
    expect(await account.login(new AbortController().signal, hint, open)).toMatchObject({
      status: 'ready',
      authenticated: true,
    })
    expect(fixture.begin).toHaveBeenCalledWith({ kind: 'githubDotCom', method: 'web' })
    expect(open).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=fixture')
    expect(fixture.advance).toHaveBeenCalledWith({ flowId: 'selected' })
    expect(fixture.stop).toHaveBeenCalledOnce()
  })

  it('does not consent to plaintext token persistence automatically', async () => {
    fixture.begin.mockResolvedValue({
      flowId: 'selected',
      step: { kind: 'completed', result: { status: 'needs-plaintext-consent' } },
    })
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    await expect(
      account.login(
        new AbortController().signal,
        () => {},
        async () => {},
      ),
    ).rejects.toThrow('secure credential storage')
    expect(fixture.advance).not.toHaveBeenCalled()
    expect(fixture.stop).toHaveBeenCalledOnce()
  })

  it('reuses forced cleanup when graceful SDK shutdown fails', async () => {
    fixture.stop.mockRejectedValueOnce(new Error('Native stop failed'))
    const account = new CopilotAccount(await temporaryDirectory(), () => ({}))
    await account.check(new AbortController().signal)
    expect(fixture.forceStop).toHaveBeenCalledOnce()
  })
})
