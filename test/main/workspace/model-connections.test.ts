import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { idleEvent, sdk, seedCopilotConnection } from '../agents/adapters/copilot/test-support'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { untilAborted } from '../../../src/main/agents/runtime/cancellation'
import type { ModelAccountAdapter } from '../../../src/main/providers/model-accounts'
import { isModelConnected, type ModelAccountStatus } from '../../../src/shared/model-connections'
import type { NativeModelProviderKind } from '../../../src/shared/model-provider'
import { testCredentialCipher } from '../../support/credential-cipher'
import { ProviderStore } from '../../../src/main/providers/store'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { StoragePaths } from '../../../src/main/storage/paths'
import { CopilotAccount } from '../../../src/main/agents/adapters/copilot/account'

const endpoint = {
  type: 'openai',
  baseUrl: 'https://models.invalid/v1',
  wireApi: 'responses',
} as const

const disconnected: ModelAccountStatus = {
  status: 'disconnected',
  authenticated: false,
  error: null,
  models: [],
}
const ready: ModelAccountStatus = {
  status: 'ready',
  authenticated: true,
  error: null,
  models: [],
}
const controllers: WorkspaceController[] = []
afterEach(async () => {
  sdk.listener?.(idleEvent())
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function adapters() {
  const account = (): ModelAccountAdapter => ({
    check: vi.fn(async () => disconnected),
    logout: vi.fn(async () => disconnected),
    login: vi.fn(async () => ready),
  })
  return {
    copilot: account(),
    codex: account(),
    'claude-code': account(),
    gemini: account(),
    cursor: account(),
  }
}

async function fixture(sources = adapters()) {
  const directory = join(await temporaryDirectory(), 'app-data')
  seedCopilotConnection(new StoragePaths(directory).modelAccount('copilot'))
  const providers = new ProviderStore(
    join(directory, 'providers'),
    testCredentialCipher(),
    new SettingsStore(directory),
  )
  const controller = new WorkspaceController(
    directory,
    undefined,
    providers,
    undefined,
    undefined,
    sources,
  )
  controllers.push(controller)
  await controller.initialize()
  return controller
}

describe('workspace model source connections', () => {
  it('coalesces one native catalogue read, keeps other sources independent and does not count discovery as Agent work', async () => {
    const sources = adapters()
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    sources.codex.check = vi.fn(async () => {
      await waiting
      return { ...ready, models: [{ id: 'codex-live-model', name: 'Codex live' }] }
    })
    const controller = await fixture(sources)
    const first = controller.listProviderModels({ type: 'codex' })
    const second = controller.listProviderModels({ type: 'codex' })
    try {
      expect(second).toBe(first)
      expect(controller.hasActiveWork()).toBe(false)
      await vi.waitFor(() => expect(sources.codex.check).toHaveBeenCalledOnce())
      expect(sources.copilot.check).not.toHaveBeenCalled()
      expect(sources['claude-code'].check).not.toHaveBeenCalled()
    } finally {
      release()
    }
    const snapshot = await first
    expect(
      snapshot.modelConnections?.find((source) => source.provider === 'codex')?.models,
    ).toEqual([{ id: 'codex-live-model', name: 'Codex live' }])
    expect(snapshot.connection.authenticated).toBe(false)
  })

  it('loads saved API profiles from their actual authenticated directory instead of profile hints', async () => {
    vi.stubEnv('CATALOGUE_KEY', 'synthetic-unselected-ambient-key')
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        data: [{ id: 'api-live-model', name: 'API live model' }],
      }),
    )
    const controller = await fixture()
    const { profile } = await controller.saveProvider({
      name: 'API catalogue',
      provider: { ...endpoint, apiKeyEnv: 'CATALOGUE_KEY' },
      environment: [{ name: 'CATALOGUE_KEY', value: 'synthetic-selected-catalogue-key' }],
    })
    const snapshot = await controller.listProviderModels({ type: 'profile', id: profile.id })
    expect(
      snapshot.modelConnections?.find((entry) => entry.profileId === profile.id),
    ).toMatchObject({
      status: 'ready',
      authenticated: true,
      models: [{ id: 'api-live-model', name: 'API live model' }],
    })
    expect(new Headers(request.mock.calls[0]![1]?.headers).get('Authorization')).toBe(
      'Bearer synthetic-selected-catalogue-key',
    )
    expect(JSON.stringify(snapshot)).not.toContain('synthetic-selected-catalogue-key')
  })

  it('does not coalesce an API profile named codex with the native Codex account or abort that account on profile removal', async () => {
    const sources = adapters()
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    sources.codex.check = vi.fn(async () => {
      await waiting
      return { ...ready, models: [{ id: 'native-codex-model', name: 'Native Codex' }] }
    })
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        data: [{ id: 'api-model' }],
      }),
    )
    const controller = await fixture(sources)
    const { profile: saved } = await controller.saveProvider({
      name: 'codex',
      provider: endpoint,
      environment: [],
    })
    const native = controller.listProviderModels({ type: 'codex' })
    try {
      const profile = controller.listProviderModels({ type: 'profile', id: saved.id })
      expect(profile).not.toBe(native)
      await profile
      expect(request).toHaveBeenCalledOnce()
      expect(
        controller.snapshot().modelConnections?.find((entry) => entry.profileId === saved.id)
          ?.models,
      ).toEqual([{ id: 'api-model', name: 'api-model' }])
      await controller.command({ type: 'remove-provider', id: saved.id })
      expect(
        controller.snapshot().modelConnections?.some((entry) => entry.profileId === saved.id),
      ).toBe(false)
    } finally {
      release()
    }
    await native
    expect(
      controller.snapshot().modelConnections?.find((entry) => entry.provider === 'codex')?.models,
    ).toEqual([{ id: 'native-codex-model', name: 'Native Codex' }])
  })

  it('starts a fresh read after key rotation without waiting for or publishing the aborted old catalogue', async () => {
    let release!: (response: Response) => void
    const oldResponse = new Promise<Response>((resolve) => {
      release = resolve
    })
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => oldResponse)
      .mockImplementation(async () => Response.json({ data: [{ id: 'new-model' }] }))
    const controller = await fixture()
    const { profile } = await controller.saveProvider({
      name: 'Changing catalogue',
      provider: { ...endpoint, apiKeyEnv: 'OPENAI_API_KEY' },
      environment: [{ name: 'OPENAI_API_KEY', value: 'synthetic-original-key' }],
    })
    const reference = { type: 'profile' as const, id: profile.id }
    const old = controller.listProviderModels(reference)
    const outcome = old.then(
      () => ({ resolved: true, error: null }),
      (error: unknown) => ({ resolved: false, error }),
    )
    let fresh: Promise<unknown> | undefined
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
      expect(controller.hasActiveWork()).toBe(false)
      await controller.saveProvider({
        id: profile.id,
        name: profile.name,
        provider: profile.provider,
        environment: [{ name: 'OPENAI_API_KEY', value: 'synthetic-rotated-key' }],
      })
      fresh = controller.listProviderModels(reference)
      expect(fresh).not.toBe(old)
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
      expect(new Headers(request.mock.calls[0]![1]?.headers).get('Authorization')).toBe(
        'Bearer synthetic-original-key',
      )
      expect(new Headers(request.mock.calls[1]![1]?.headers).get('Authorization')).toBe(
        'Bearer synthetic-rotated-key',
      )
      expect(controller.hasActiveWork()).toBe(false)
      await fresh
      expect(
        controller.snapshot().modelConnections?.find((entry) => entry.profileId === profile.id)
          ?.models,
      ).toEqual([{ id: 'new-model', name: 'new-model' }])
    } finally {
      release(Response.json({ data: [{ id: 'old-model' }] }))
      await outcome
    }
    const previous = await outcome
    expect(previous.resolved).toBe(false)
    expect(String(previous.error)).toMatch(/settings changed|Stopped by the user/)
    await fresh
    expect(
      controller.snapshot().modelConnections?.find((entry) => entry.profileId === profile.id)
        ?.models,
    ).toEqual([{ id: 'new-model', name: 'new-model' }])
  })

  it('preserves native login, Providers, active project and discussion history across close/reopen; explicit logout stays out', async () => {
    const directory = await temporaryDirectory()
    const credentials = join(directory, 'synthetic-native-account-state.json')
    const kinds = ['copilot', 'codex', 'claude-code', 'gemini', 'cursor'] as const
    await writeFile(
      credentials,
      JSON.stringify(Object.fromEntries(kinds.map((kind) => [kind, true]))),
    )
    const logout = vi.fn()
    const nativeState = async (): Promise<Record<NativeModelProviderKind, boolean>> =>
      JSON.parse(await readFile(credentials, 'utf8'))
    const source = (provider: NativeModelProviderKind): ModelAccountAdapter => ({
      check: async () => ((await nativeState())[provider] ? ready : disconnected),
      login: async () => {
        const state = await nativeState()
        state[provider] = true
        await writeFile(credentials, JSON.stringify(state))
        return ready
      },
      logout: async () => {
        logout(provider)
        const state = await nativeState()
        state[provider] = false
        await writeFile(credentials, JSON.stringify(state))
        return disconnected
      },
    })
    const reopen = async () => {
      const controller = new WorkspaceController(
        join(directory, 'app-data'),
        undefined,
        undefined,
        undefined,
        undefined,
        {
          copilot: source('copilot'),
          codex: source('codex'),
          'claude-code': source('claude-code'),
          gemini: source('gemini'),
          cursor: source('cursor'),
        },
      )
      controllers.push(controller)
      await controller.initialize()
      await controller.checkModelConnections()
      return controller
    }
    const first = await reopen()
    const opened = await first.openProject(await makeRepository())
    await first.saveProvider({ name: 'Custom Codex', provider: endpoint, environment: [] })
    const before = await first.command({
      type: 'create-discussion',
      projectId: opened.activeProjectId!,
      title: 'Retained discussion',
    })
    const credentialsBefore = await readFile(credentials, 'utf8')
    await first.shutdown()
    expect(logout).not.toHaveBeenCalled()
    expect(await readFile(credentials, 'utf8')).toBe(credentialsBefore)
    const second = await reopen()
    const restored = second.snapshot()
    expect(
      restored.modelConnections?.filter(isModelConnected).map((entry) => entry.provider),
    ).toEqual(kinds)
    expect(restored.activeProjectId).toBe(before.activeProjectId)
    expect(restored.providers).toEqual(before.providers)
    expect(restored.discussions).toEqual(before.discussions)
    expect(restored.projects[0]!.team).toEqual(before.projects[0]!.team)
    await second.signOutModel('codex')
    await second.shutdown()
    const third = await reopen()
    expect(
      third
        .snapshot()
        .modelConnections?.filter(isModelConnected)
        .map((entry) => entry.provider),
    ).toEqual(['copilot', 'claude-code', 'gemini', 'cursor'])
    expect(third.snapshot().providers).toEqual(before.providers)
    expect(third.snapshot().discussions).toEqual(before.discussions)
    expect(logout).toHaveBeenCalledExactlyOnceWith('codex')
  })

  it('keeps Copilot disconnected across checks, catalogue reads, and restart until Connect', async () => {
    const directory = await temporaryDirectory()
    const reopen = async () => {
      const controller = new WorkspaceController(
        directory,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          ...adapters(),
          copilot: new CopilotAccount(
            new StoragePaths(directory).modelAccount('copilot'),
            () => ({}),
          ),
        },
      )
      controllers.push(controller)
      await controller.initialize()
      return controller
    }
    const provider = { type: 'copilot' } as const
    const openBrowser = vi.fn(async () => {})
    const connect = async (controller: WorkspaceController) => {
      controller.startModelLogin(provider.type, openBrowser)
      await vi.waitFor(() => expect(controller.snapshot().connection.authenticated).toBe(true))
      expect(openBrowser).not.toHaveBeenCalled()
    }
    sdk.authType = 'gh-cli'
    const first = await reopen()
    await first.checkModelConnections()
    await first.listProviderModels(provider)
    expect(first.snapshot().connection).toMatchObject(disconnected)
    expect(sdk.clients).toHaveLength(0)

    await connect(first)
    await expect(first.connect()).resolves.toMatchObject({ connection: { authenticated: true } })
    const clients = sdk.clients.length
    const stopped = sdk.stop.mock.calls.length
    await expect(first.signOutModel(provider.type)).resolves.toMatchObject({
      connection: disconnected,
    })
    expect(sdk.stop).toHaveBeenCalledTimes(stopped + 1)
    await first.checkModelConnections()
    expect(first.snapshot().connection).toMatchObject(disconnected)
    await first.shutdown()

    const next = await reopen()
    await next.checkModelConnections()
    await next.listProviderModels(provider)
    expect(next.snapshot().connection).toMatchObject(disconnected)
    await expect(next.connect()).resolves.toMatchObject({
      connection: {
        authenticated: false,
        error: expect.stringContaining('Connect GitHub Copilot'),
      },
    })
    expect(sdk.clients).toHaveLength(clients)
    await connect(next)
    expect(next.snapshot().connection.models).toMatchObject([{ id: 'model-1', name: 'Model 1' }])
  })

  it('updates legacy Copilot status after disconnect and blocks new work during the change', async () => {
    const sources = adapters()
    sources.copilot.check = vi.fn(async () => ready)
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    sources.copilot.logout = vi.fn(async (signal) => {
      await untilAborted(() => waiting, signal)
      return disconnected
    })
    const controller = await fixture(sources)
    await controller.connect()
    await controller.checkModelConnections()
    const before = sdk.stop.mock.calls.length
    const pending = controller.signOutModel('copilot')
    await vi.waitFor(() => expect(sources.copilot.logout).toHaveBeenCalledOnce())
    expect(sdk.stop.mock.calls.length).toBe(before + 1)
    expect(() => controller.startModelLogin('codex', async () => {})).toThrow(
      'Provider configuration is changing',
    )
    release()
    const signedOut = await pending
    expect(signedOut.connection).toMatchObject({ status: 'disconnected', authenticated: false })
    expect(signedOut.modelConnections?.filter(isModelConnected)).toEqual([])
    controller.startModelLogin('copilot', async () => {})
    await vi.waitFor(() => expect(controller.snapshot().connection.authenticated).toBe(true))
  })

  it('coalesces background checks without treating them as Agent work or blocking Provider saves', async () => {
    const sources = adapters()
    const waiting = new Promise<void>(() => {})
    sources.copilot.check = vi.fn(async () => ({
      ...ready,
      accessToken: 'fixture-token',
      email: 'fixture@example.invalid',
    }))
    sources.codex.check = vi.fn(async (signal) => {
      await untilAborted(() => waiting, signal)
      return ready
    })
    const controller = await fixture(sources)
    const check = controller.checkModelConnections()
    expect(controller.checkModelConnections()).toBe(check)
    await vi.waitFor(() => expect(controller.snapshot().connection.authenticated).toBe(true))
    expect(controller.hasActiveWork()).toBe(false)
    expect(JSON.stringify(controller.snapshot())).not.toMatch(/fixture-token|fixture@example/)
    await expect(
      controller.saveProvider({ name: 'Custom Codex', provider: endpoint, environment: [] }),
    ).resolves.toMatchObject({ profile: { provider: endpoint, environmentNames: [] } })
    await controller.shutdown()
    await check
    for (const source of Object.values(sources)) expect(source.check).toHaveBeenCalledOnce()
    expect(controller.snapshot().modelConnections?.filter(isModelConnected)).toEqual([])
  })

  it('tracks non-Copilot connections independently and cancels only the selected sign-in', async () => {
    const sources = adapters()
    sources['claude-code'].check = vi.fn(async () => ready)
    const waiting = new Promise<void>(() => {})
    sources.codex.login = vi.fn(async (signal, hint, openUrl) => {
      hint({ url: 'https://auth.openai.com/activate', userCode: 'FIXTURE-CODE' })
      await openUrl('https://auth.openai.com/activate')
      await untilAborted(() => waiting, signal)
      return ready
    })
    const controller = await fixture(sources)
    await controller.checkModelConnections()
    expect(controller.snapshot().connection.authenticated).toBe(false)
    expect(
      controller
        .snapshot()
        .modelConnections?.filter(isModelConnected)
        .map((entry) => entry.provider),
    ).toEqual(['claude-code'])
    const open = vi.fn(async () => {})
    controller.startModelLogin('codex', open)
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
    await controller.checkModelConnections()
    expect(
      controller.snapshot().modelConnections?.find((entry) => entry.provider === 'codex'),
    ).toMatchObject({ signingIn: true, login: { userCode: 'FIXTURE-CODE' } })
    await controller.cancelModelLogin('codex')
    expect(
      controller.snapshot().modelConnections?.find((entry) => entry.provider === 'codex'),
    ).toMatchObject({ signingIn: false, login: null, authenticated: false })
    expect(
      controller
        .snapshot()
        .modelConnections?.filter(isModelConnected)
        .map((entry) => entry.provider),
    ).toEqual(['claude-code'])
  })

  it('rejects native sign-in while an Agent operation is pending', async () => {
    const sources = adapters()
    const controller = await fixture(sources)
    const opened = await controller.openProject(await makeRepository())
    await controller.connect()
    const created = await controller.command({
      type: 'create-discussion',
      projectId: opened.projects[0]!.id,
      title: 'Active Agent',
    })
    sdk.autoIdle = false
    await controller.command({
      type: 'send',
      discussionId: created.discussions[0]!.id,
      content: 'Wait for the fixture.',
    })
    await vi.waitFor(() => expect(controller.snapshot().agentRuns).toHaveLength(1))
    expect(() => controller.startModelLogin('codex', async () => {})).toThrow(
      'Stop active Agent work',
    )
    expect(sources.codex.login).not.toHaveBeenCalled()
    expect(() => controller.signOutModel('copilot')).toThrow('Stop active Agent work')
    expect(sources.copilot.logout).not.toHaveBeenCalled()
    await controller.command({ type: 'stop-discussion', discussionId: created.discussions[0]!.id })
    await vi.waitFor(() => expect(controller.snapshot().agentRuns).toHaveLength(0), {
      timeout: 10_000,
    })
  })
})
