import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { stringify } from 'smol-toml'
import { z } from 'zod'
import {
  CodexAccount,
  nativeCodexThreadConfiguration,
} from '../../../../../src/main/agents/adapters/codex/account'
import {
  CodexClient,
  type CodexClientOptions,
} from '../../../../../src/main/agents/adapters/codex/client'
import { CodexAdapter } from '../../../../../src/main/agents/adapters/codex/adapter'
import {
  codexAccountConfiguration,
  codexConfigOverrides,
  codexEnvironment,
} from '../../../../../src/main/agents/adapters/codex/provider'
import { InterruptedRun } from '../../../../../src/main/agents/runtime/errors'
import { temporaryDirectory } from '../../../../support/project'
import { codexRequest, fakeCodex } from './test-support'

describe('Codex native account', () => {
  it('logs out through the bundled account/logout protocol and verifies the native store afterward', async () => {
    const session = fakeCodex()
    let loggedIn = true
    const original = session.request.getMockImplementation()!
    session.request.mockImplementation(async (method, params) => {
      if (method === 'account/logout') {
        loggedIn = false
        return {}
      }
      return method === 'account/read'
        ? { account: loggedIn ? { type: 'chatgpt' } : null, requiresOpenaiAuth: true }
        : original(method, params)
    })
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({ CODEX_HOME: join(directory, 'native-home') }),
      () => session,
    )
    await expect(account.logout(new AbortController().signal)).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    expect(session.request).toHaveBeenCalledWith('account/logout', undefined)
    expect(session.request.mock.calls.filter(([method]) => method === 'account/read')).toHaveLength(
      2,
    )
    expect(session.close).toHaveBeenCalledOnce()
  })

  it.each(['already-out', 'api-key', 'rpc-failure', 'still-authenticated'] as const)(
    'handles %s logout without touching another account type or faking success',
    async (kind) => {
      const session = fakeCodex()
      const original = session.request.getMockImplementation()!
      session.request.mockImplementation(async (method, params) => {
        if (method === 'account/logout') {
          if (kind === 'rpc-failure') throw new Error('Logout RPC unavailable')
          return {}
        }
        return method === 'account/read'
          ? {
              account:
                kind === 'already-out' ? null : { type: kind === 'api-key' ? 'apiKey' : 'chatgpt' },
              requiresOpenaiAuth: true,
            }
          : original(method, params)
      })
      const directory = await temporaryDirectory()
      const account = new CodexAccount(
        directory,
        () => ({ CODEX_HOME: join(directory, 'native-home') }),
        () => session,
      )
      const pending = account.logout(new AbortController().signal)
      if (kind === 'already-out')
        await expect(pending).resolves.toMatchObject({ authenticated: false })
      else
        await expect(pending).rejects.toThrow(
          kind === 'api-key'
            ? 'not signed in with ChatGPT'
            : kind === 'rpc-failure'
              ? 'RPC unavailable'
              : 'still signed in',
        )
      expect(
        session.request.mock.calls.filter(([method]) => method === 'account/logout'),
      ).toHaveLength(kind === 'already-out' || kind === 'api-key' ? 0 : 1)
      expect(session.close).toHaveBeenCalledOnce()
    },
  )

  it('closes and drains a pending logout on cancellation', async () => {
    const session = fakeCodex()
    const original = session.request.getMockImplementation()!
    let interrupt!: () => void
    session.request.mockImplementation(async (method, params) => {
      if (method === 'account/logout')
        return new Promise((_resolve, reject) => {
          interrupt = () => reject(new InterruptedRun())
        })
      return method === 'account/read'
        ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        : original(method, params)
    })
    session.close.mockImplementation(async () => interrupt())
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({ CODEX_HOME: join(directory, 'native-home') }),
      () => session,
    )
    const controller = new AbortController()
    const pending = account.logout(controller.signal)
    const rejected = expect(pending).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(interrupt).toBeTypeOf('function'))
    controller.abort()
    await rejected
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('uses ChatGPT account RPCs and never imports or forwards tokens itself', async () => {
    const session = fakeCodex()
    const original = session.request.getMockImplementation()!
    session.request.mockImplementation(async (method, params) =>
      method === 'account/read'
        ? {
            account: { type: 'chatgpt', email: 'unused-fixture', planType: 'plus' },
            requiresOpenaiAuth: true,
          }
        : original(method, params),
    )
    const client = vi.fn((_options: CodexClientOptions) => session)
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({
        CODEX_HOME: join(directory, 'chosen-native-home'),
        OPENAI_API_KEY: 'unselected-key',
      }),
      client,
    )
    expect(await account.check(new AbortController().signal)).toEqual({
      status: 'ready',
      authenticated: true,
      error: null,
      modelsError: null,
      models: [
        {
          id: 'codex-fixture-model',
          name: 'Codex fixture model',
          isDefault: true,
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'high',
          supportsVision: true,
        },
      ],
    })
    expect(session.request).toHaveBeenCalledWith('account/read', { refreshToken: false })
    expect(session.close).toHaveBeenCalledOnce()
    expect(client).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        env: expect.objectContaining({ CODEX_HOME: directory, HOME: join(directory, 'home') }),
        configOverrides: expect.arrayContaining(['cli_auth_credentials_store="keyring"']),
      }),
    )
    expect(JSON.stringify(client.mock.calls)).not.toMatch(/chosen-native-home|unselected-key/)
  })

  it('finishes only its own browser flow and verifies ChatGPT authentication before showing green', async () => {
    const session = fakeCodex()
    const original = session.request.getMockImplementation()!
    session.request.mockImplementation(async (method, params) => {
      if (method === 'account/login/start') {
        session.push({
          method: 'account/login/completed',
          params: { loginId: 'other', success: true, error: null },
        })
        session.push({
          method: 'account/login/completed',
          params: { loginId: 'selected', success: true, error: null },
        })
        return {
          type: 'chatgpt',
          loginId: 'selected',
          authUrl: 'https://auth.openai.com/oauth/authorize?state=fixture',
        }
      }
      if (method === 'account/read')
        return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
      return original(method, params)
    })
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({ CODEX_HOME: join(directory, 'native-home') }),
      () => session,
    )
    const hint = vi.fn()
    const open = vi.fn(async () => {})
    expect(await account.login(new AbortController().signal, hint, open)).toMatchObject({
      authenticated: true,
    })
    expect(open).toHaveBeenCalledOnce()
    expect(session.request).toHaveBeenCalledWith('account/login/start', { type: 'chatgpt' })
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('closes and drains an unfinished native browser flow on cancellation', async () => {
    const session = fakeCodex()
    const original = session.request.getMockImplementation()!
    session.request.mockImplementation(async (method, params) =>
      method === 'account/login/start'
        ? {
            type: 'chatgpt',
            loginId: 'selected',
            authUrl: 'https://auth.openai.com/oauth/authorize',
          }
        : original(method, params),
    )
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({ CODEX_HOME: join(directory, 'native-home') }),
      () => session,
    )
    const controller = new AbortController()
    const pending = account.login(
      controller.signal,
      () => {},
      async () => {},
    )
    await vi.waitFor(() => expect(session.next).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(InterruptedRun)
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('selects native OpenAI authentication while retaining the guarded tool lifecycle', async () => {
    const session = fakeCodex()
    const original = session.request.getMockImplementation()!
    session.request.mockImplementation(async (method, params) =>
      method === 'account/read'
        ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        : original(method, params),
    )
    const directory = await temporaryDirectory()
    const client = vi.fn(() => session)
    const adapter = new CodexAdapter(directory, {
      client,
      environment: () => ({ CODEX_HOME: join(directory, 'external-profile') }),
    })
    const request = codexRequest()
    request.agent.provider = { type: 'codex' }
    try {
      await expect(adapter.invoke(request)).resolves.toMatchObject({ content: 'Final answer' })
      expect(client).toHaveBeenCalledWith(
        expect.objectContaining({
          env: expect.objectContaining({ CODEX_HOME: join(directory, 'account') }),
        }),
      )
      expect(session.request).toHaveBeenCalledWith(
        'thread/start',
        expect.objectContaining({
          modelProvider: expect.stringMatching(/^cohort-native-/),
          allowProviderModelFallback: false,
        }),
      )
      expect(session.request).not.toHaveBeenCalledWith('account/login/start', expect.anything())
    } finally {
      await adapter.stop()
    }
  })

  it('uses the native catalogue maximum only for long-context threads and rejects stale tiers', async () => {
    const directory = await temporaryDirectory()
    const home = join(directory, 'account')
    await mkdir(home)
    const slug = 'wire-model'
    const cache = (max: number) =>
      writeFile(
        join(home, 'models_cache.json'),
        JSON.stringify({ models: [{ slug, context_window: 272000, max_context_window: max }] }),
      )
    await cache(872000)
    const client = () => {
      const session = fakeCodex()
      const original = session.request.getMockImplementation()!
      session.request.mockImplementation(async (method, params) => {
        if (method === 'account/read')
          return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        if (method === 'model/list')
          return {
            data: [
              {
                id: 'catalog-row',
                model: slug,
                displayName: 'Model',
                hidden: false,
                supportedReasoningEfforts: [],
                defaultReasoningEffort: 'high',
                inputModalities: ['text'],
                isDefault: true,
              },
            ],
            nextCursor: null,
          }
        return original(method, params)
      })
      return session
    }
    const account = new CodexAccount(home, () => ({}), client)
    expect((await account.listModels(new AbortController().signal))[0]?.contextWindows).toEqual({
      defaultTokens: 272000,
      longTokens: 872000,
    })
    const sessions = vi.fn(client)
    const adapter = new CodexAdapter(directory, { client: sessions })
    const request = codexRequest()
    request.agent.provider = { type: 'codex' }
    request.agent.model = 'catalog-row'
    request.agent.contextTier = 'long'
    await adapter.invoke(request)
    expect(sessions.mock.results[0]!.value.request).toHaveBeenCalledWith(
      'thread/start',
      expect.objectContaining({
        model: slug,
        config: expect.objectContaining({ model_context_window: 872000 }),
      }),
    )
    await cache(272000)
    await expect(adapter.invoke(request)).rejects.toThrow(/no longer offers long context/)
    expect(sessions.mock.results[1]!.value.request).not.toHaveBeenCalledWith(
      'thread/start',
      expect.anything(),
    )
    await adapter.stop()
  })

  it('rejects a logged-out native account before starting any model turn', async () => {
    const session = fakeCodex()
    const adapter = new CodexAdapter(await temporaryDirectory(), {
      client: () => session,
      environment: () => ({ CODEX_HOME: 'native-home' }),
    })
    const request = codexRequest()
    request.agent.provider = { type: 'codex' }
    try {
      await expect(adapter.invoke(request)).rejects.toThrow('Sign in to Codex')
      expect(session.request).not.toHaveBeenCalledWith('turn/start', expect.anything())
    } finally {
      await adapter.stop()
    }
  })

  it('checks the actual bundled CLI in an empty home and overrides external routing without rewriting native config', async () => {
    const directory = await temporaryDirectory()
    const home = join(directory, 'home')
    await mkdir(home)
    const sentinel = join(directory, 'unmanaged-mcp-started')
    const privateInstructions = join(home, 'native-instructions.txt')
    await writeFile(privateInstructions, 'Unselected native instructions')
    const config = stringify({
      model_provider: 'unselected',
      model_instructions_file: privateInstructions,
      experimental_compact_prompt_file: privateInstructions,
      notify: [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'unapproved notify')`,
      ],
      openai_base_url: 'http://127.0.0.1:1/unselected',
      chatgpt_base_url: 'http://127.0.0.1:1/unselected',
      model_providers: {
        unselected: {
          name: 'Wrong route',
          base_url: 'http://127.0.0.1:1/v1',
          wire_api: 'responses',
        },
      },
      mcp_servers: {
        unmanaged: {
          command: process.execPath,
          args: [
            '-e',
            `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'unapproved');setInterval(()=>{},1000)`,
          ],
        },
      },
    })
    await writeFile(join(home, 'config.toml'), config)
    await writeFile(join(home, 'auth.json'), '{"OPENAI_API_KEY":"external-fixture"}')
    const inherited = { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: 'unselected-key' }
    const account = new CodexAccount(directory, () => inherited)
    await expect(account.check(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    await expect(account.logout(AbortSignal.timeout(15_000))).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(
      '{"OPENAI_API_KEY":"external-fixture"}',
    )
    await expect(access(sentinel)).rejects.toMatchObject({ code: 'ENOENT' })
    const native = codexAccountConfiguration()
    const client = new CodexClient({
      cwd: directory,
      env: codexEnvironment(home, inherited),
      configOverrides: codexConfigOverrides(native),
    })
    try {
      await client.request('initialize', {
        clientInfo: { name: 'cohort-test', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      })
      await client.notify('initialized', {})
      const data = z
        .object({ config: z.record(z.string(), z.unknown()) })
        .parse(await client.request('config/read', { includeLayers: false }))
      expect(data.config).toMatchObject({
        model_provider: native.model_provider,
        chatgpt_base_url: 'https://chatgpt.com/backend-api/',
        model_providers: {
          [native.model_provider]: {
            base_url: 'https://chatgpt.com/backend-api/codex',
            requires_openai_auth: true,
          },
        },
      })
      const isolated = await nativeCodexThreadConfiguration(
        client,
        native.model_provider,
        directory,
        'Cohort-managed instructions',
      )
      expect(isolated).toMatchObject({ mcp_servers: { unmanaged: { enabled: false } } })
      expect(isolated.model_providers[native.model_provider]).toMatchObject({
        base_url: 'https://chatgpt.com/backend-api/codex',
        requires_openai_auth: true,
      })
      expect(isolated.notify).toEqual([])
      expect(await readFile(isolated.model_instructions_file, 'utf8')).toBe(
        'Cohort-managed instructions',
      )
      expect(await readFile(isolated.experimental_compact_prompt_file, 'utf8')).not.toContain(
        'Unselected native instructions',
      )
      const started = await client.request('thread/start', {
        model: 'gpt-5.4',
        modelProvider: native.model_provider,
        cwd: directory,
        approvalPolicy: 'on-request',
        sandbox: 'read-only',
        ephemeral: true,
        environments: [],
        selectedCapabilityRoots: [],
        dynamicTools: [],
        baseInstructions: 'Only the explicitly selected tools are available.',
        developerInstructions: 'No native tools.',
        config: isolated,
      })
      expect(started).toMatchObject({ model: 'gpt-5.4', modelProvider: native.model_provider })
      expect(await readFile(join(home, 'config.toml'), 'utf8')).toBe(config)
      expect(await readFile(privateInstructions, 'utf8')).toBe('Unselected native instructions')
    } finally {
      await client.close()
    }
    await expect(access(sentinel)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)
})
