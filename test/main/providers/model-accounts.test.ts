import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ModelAccounts,
  modelLoginUrl,
  type ModelAccountAdapter,
} from '../../../src/main/providers/model-accounts'
import {
  initialModelConnections,
  isModelConnected,
  modelConnectionsFor,
  type ModelAccountStatus,
} from '../../../src/shared/model-connections'
import { providerProfileInputSchema } from '../../../src/shared/provider-profiles'
import { snapshotSchema } from '../../../src/shared/contracts'
import { snapshotFixture } from '../../support/renderer'
import { untilAborted } from '../../../src/main/agents/runtime/cancellation'

import { ipcArguments } from '../../../src/shared/ipc'

const disconnected: ModelAccountStatus = {
  status: 'disconnected',
  authenticated: false,
  error: null,
  models: [],
}
const ready: ModelAccountStatus = { status: 'ready', authenticated: true, error: null, models: [] }
function adapters() {
  const adapter = (): ModelAccountAdapter => ({
    check: vi.fn(async () => disconnected),
    logout: vi.fn(async () => disconnected),
    login: vi.fn(async () => ready),
  })
  return {
    copilot: adapter(),
    codex: adapter(),
    'claude-code': adapter(),
    gemini: adapter(),
    cursor: adapter(),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('model account connections', () => {
  it('allows sign-out IPC only for a single supported native provider', () => {
    for (const provider of ['copilot', 'codex', 'claude-code', 'gemini', 'cursor'])
      expect(ipcArguments.signOutModel.parse([provider])).toEqual([provider])
    for (const args of [[], ['cc-switch'], ['profile'], ['codex', 'other'], ['unknown']])
      expect(ipcArguments.signOutModel.safeParse(args).success).toBe(false)
  })

  it('signs out only the selected source, retains the others and permits sign-in again', async () => {
    const sources = adapters()
    for (const source of Object.values(sources)) source.check = vi.fn(async () => ready)
    const accounts = new ModelAccounts(sources, () => {})
    await accounts.check()
    await accounts.logout('codex')
    expect(
      accounts
        .snapshot()
        .filter(isModelConnected)
        .map((entry) => entry.provider),
    ).toEqual(['copilot', 'claude-code', 'gemini', 'cursor'])
    expect(sources.codex.logout).toHaveBeenCalledOnce()
    expect(sources.copilot.logout).not.toHaveBeenCalled()
    expect(sources['claude-code'].logout).not.toHaveBeenCalled()
    accounts.startLogin('codex', async () => {})
    await vi.waitFor(() => expect(accounts.snapshot().filter(isModelConnected)).toHaveLength(5))
    await accounts.stop()
  })

  it.each(['failure', 'still-authenticated'] as const)(
    'rejects %s logout, reports a redacted error and preserves the last-known login for retry',
    async (kind) => {
      const sources = adapters()
      sources.codex.check = vi.fn(async () => ready)
      sources.codex.logout = vi.fn(async () => {
        if (kind === 'failure') throw new Error('Logout failed: {"access_token":"fixture-secret"}')
        return ready
      })
      const accounts = new ModelAccounts(sources, () => {})
      await accounts.check()
      await expect(accounts.logout('codex')).rejects.toThrow(
        kind === 'failure' ? 'Logout failed' : 'still signed in',
      )
      const entry = accounts.snapshot().find((entry) => entry.provider === 'codex')!
      expect(entry).toMatchObject({ status: 'error', authenticated: true, signingIn: false })
      expect(entry.error).not.toContain('fixture-secret')
      expect(isModelConnected(entry)).toBe(false)
      await accounts.stop()
    },
  )

  it('does not cancel a pending logout through sign-in cancellation or duplicate it during checks', async () => {
    const sources = adapters()
    let release!: () => void
    let signal!: AbortSignal
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    sources.codex.logout = vi.fn(async (current) => {
      signal = current
      await untilAborted(() => waiting, current)
      return disconnected
    })
    const accounts = new ModelAccounts(sources, () => {})
    const logout = accounts.logout('codex')
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(() => accounts.logout('codex')).toThrow('active account operation')
    expect(() => accounts.startLogin('codex', async () => {})).toThrow('active account operation')
    await accounts.cancelLogin('codex')
    await accounts.check()
    expect(signal.aborted).toBe(false)
    expect(sources.codex.check).not.toHaveBeenCalled()
    release()
    await logout
    await accounts.stop()
  })

  it('drains an interrupted logout on shutdown without signing out any additional account', async () => {
    const sources = adapters()
    const waiting = new Promise<ModelAccountStatus>(() => {})
    sources.codex.logout = vi.fn((signal) => untilAborted(() => waiting, signal))
    const accounts = new ModelAccounts(sources, () => {})
    const pending = accounts.logout('codex')
    const rejected = expect(pending).rejects.toThrow('Sign-out was interrupted')
    await Promise.resolve()
    await accounts.stop()
    await rejected
    expect(sources.codex.logout).toHaveBeenCalledOnce()
    expect(sources.copilot.logout).not.toHaveBeenCalled()
    expect(sources['claude-code'].logout).not.toHaveBeenCalled()
  })

  it('bounds logout and reports timeout instead of silently publishing a disconnected success', async () => {
    const sources = adapters()
    const timeout = new AbortController()
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    const waiting = new Promise<ModelAccountStatus>(() => {})
    sources.codex.logout = vi.fn((signal) => untilAborted(() => waiting, signal))
    const accounts = new ModelAccounts(sources, () => {})
    const pending = accounts.logout('codex')
    const rejected = expect(pending).rejects.toThrow('timed out')
    await Promise.resolve()
    expect(deadline).toHaveBeenCalledWith(15_000)
    timeout.abort()
    await rejected
    expect(accounts.snapshot().find((entry) => entry.provider === 'codex')?.status).toBe('error')
    await accounts.stop()
  })

  it('requires authenticated ready status, not a running Harness or a configured key, for a green indicator', () => {
    expect(initialModelConnections().filter(isModelConnected)).toEqual([])
    expect(isModelConnected({ ...ready, authenticated: false })).toBe(false)
    expect(isModelConnected({ ...ready, status: 'error' })).toBe(false)
    expect(isModelConnected(ready)).toBe(true)
    expect(
      modelConnectionsFor(ready)
        .filter(isModelConnected)
        .map((entry) => entry.name),
    ).toEqual(['GitHub Copilot'])
    expect(modelConnectionsFor(ready, []).filter(isModelConnected)).toEqual([])
  })

  it.each(['copilot', 'codex', 'claude-code', 'gemini', 'cursor'] as const)(
    'rejects API keys on %s native account profiles',
    (type) => {
      expect(
        providerProfileInputSchema.safeParse({
          name: type,
          provider: { type },
          models: [],
          apiKey: 'fixture-key',
        }).success,
      ).toBe(false)
    },
  )

  it('checks sources independently, coalesces concurrent checks and publishes failures without hiding working sources', async () => {
    const sources = adapters()
    let release!: () => void
    const wait = new Promise<void>((ready) => {
      release = ready
    })
    sources.codex.check = vi.fn(async () => {
      await wait
      return ready
    })
    sources['claude-code'].check = vi.fn(async () => {
      throw new Error('Claude account unavailable')
    })
    const changed = vi.fn()
    const accounts = new ModelAccounts(sources, changed)
    const first = accounts.check()
    const second = accounts.check()
    expect(accounts.snapshot().every((entry) => entry.status === 'connecting')).toBe(true)
    release()
    await Promise.all([first, second])
    for (const source of Object.values(sources)) expect(source.check).toHaveBeenCalledOnce()
    expect(
      accounts
        .snapshot()
        .filter(isModelConnected)
        .map((entry) => entry.provider),
    ).toEqual(['codex'])
    expect(accounts.snapshot().find((entry) => entry.provider === 'claude-code')).toMatchObject({
      status: 'error',
      error: 'Claude account unavailable',
    })
    expect(changed).toHaveBeenCalled()
    const snapshot = snapshotFixture()
    snapshot.modelConnections = accounts.snapshot()
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot)
    await accounts.stop()
  })

  it('keeps sign-in transient, opens only the selected provider and drains explicit cancellation', async () => {
    const sources = adapters()
    const waiting = new Promise<void>(() => {})
    const begun = vi.fn()
    sources.codex.login = async (signal, hint, openUrl) => {
      hint({ url: 'https://auth.openai.com/oauth/authorize?state=ephemeral-state' })
      await openUrl('https://auth.openai.com/oauth/authorize?state=ephemeral-state')
      begun()
      await untilAborted(() => waiting, signal)
      return ready
    }
    const accounts = new ModelAccounts(sources, () => {})
    const open = vi.fn(async () => {})
    accounts.startLogin('codex', open)
    await vi.waitFor(() => expect(begun).toHaveBeenCalledOnce())
    expect(accounts.snapshot().find((entry) => entry.provider === 'codex')).toMatchObject({
      signingIn: true,
      authenticated: false,
      status: 'connecting',
      login: { url: expect.stringContaining('ephemeral-state') },
    })
    await accounts.cancelLogin('codex')
    expect(accounts.snapshot().find((entry) => entry.provider === 'codex')).toMatchObject({
      signingIn: false,
      status: 'disconnected',
      error: null,
      login: null,
    })
    expect(open).toHaveBeenCalledOnce()
    expect(accounts.snapshot().filter(isModelConnected)).toHaveLength(0)
    await accounts.stop()
  })

  it('drains startup checks on shutdown and exposes cleanup failures rather than reporting successful cancellation', async () => {
    const sources = adapters()
    const waiting = new Promise<void>(() => {})
    sources.codex.check = async (signal) => {
      try {
        await untilAborted(() => waiting, signal)
      } finally {
        throw new Error('Native client cleanup failed')
      }
    }
    const accounts = new ModelAccounts(sources, () => {})
    const check = accounts.check()
    await Promise.resolve()
    await expect(accounts.stop()).rejects.toThrow('Native client cleanup failed')
    await check
    expect(accounts.snapshot().find((entry) => entry.provider === 'codex')).toMatchObject({
      status: 'error',
      authenticated: false,
      error: 'Native client cleanup failed',
    })
  })

  it('does not start any native process after a publication synchronously requests shutdown', async () => {
    const sources = adapters()
    let stopped: Promise<void> | undefined
    const accounts = new ModelAccounts(sources, () => {
      stopped ??= accounts.stop()
    })
    await accounts.check()
    await stopped
    for (const source of Object.values(sources)) expect(source.check).not.toHaveBeenCalled()
    expect(accounts.snapshot().filter(isModelConnected)).toEqual([])
  })

  it.each([false, true])(
    'bounds %s sign-in/check operations and surfaces timeout rather than cancellation',
    async (signingIn) => {
      const timeout = new AbortController()
      const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
      const sources = adapters()
      const waiting = new Promise<ModelAccountStatus>(() => {})
      sources.codex.check = vi.fn((signal) => untilAborted(() => waiting, signal))
      sources.codex.login = vi.fn((signal) => untilAborted(() => waiting, signal))
      const accounts = new ModelAccounts(sources, () => {})
      const pending = signingIn
        ? (accounts.startLogin('codex', async () => {}), undefined)
        : accounts.check()
      await Promise.resolve()
      expect(deadline).toHaveBeenCalledWith(signingIn ? 600_000 : 15_000)
      timeout.abort()
      await pending
      await vi.waitFor(() =>
        expect(accounts.snapshot().find((entry) => entry.provider === 'codex')?.status).toBe(
          'error',
        ),
      )
      expect(accounts.snapshot().find((entry) => entry.provider === 'codex')?.error).toContain(
        'timed out',
      )
      await accounts.stop()
    },
  )

  it('redacts quoted credential fields and account identity from native errors', async () => {
    const sources = adapters()
    sources.codex.check = async () => {
      throw new Error(
        'Account fixture@example.invalid failed: {"access_token":"fixture-access","refresh_token":"fixture-refresh"}',
      )
    }
    const accounts = new ModelAccounts(sources, () => {})
    await accounts.check()
    const entry = accounts.snapshot().find((entry) => entry.provider === 'codex')!
    expect(entry.error).toContain('failed')
    expect(entry.error).not.toMatch(/fixture@example|fixture-access|fixture-refresh/)
    await accounts.stop()
  })

  it.each([
    'http://auth.openai.com/oauth/authorize',
    'https://auth.openai.com.evil.invalid/authorize',
    'https://user:secret@auth.openai.com/authorize',
    'https://auth.openai.com:9999/authorize',
    'not a URL',
  ])('rejects an untrusted native sign-in URL: %s', (url) => {
    expect(() => modelLoginUrl('codex', url)).toThrow(/invalid|untrusted/)
  })

  it('reports login failures without leaking URL query secrets or bearer credentials', async () => {
    const sources = adapters()
    sources.codex.login = async () => {
      throw new Error(
        'Failed https://auth.openai.com/path?access_token=secret-value Bearer native-secret',
      )
    }
    const accounts = new ModelAccounts(sources, () => {})
    accounts.startLogin('codex', async () => {})
    await vi.waitFor(() =>
      expect(accounts.snapshot().find((entry) => entry.provider === 'codex')?.status).toBe('error'),
    )
    const status = accounts.snapshot().find((entry) => entry.provider === 'codex')!
    expect(status.error).toContain('Failed')
    expect(status.error).not.toMatch(/secret-value|native-secret/)
    await accounts.stop()
  })
})
