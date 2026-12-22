import { link, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CursorAccount } from '../../../../../src/main/agents/adapters/cursor/account'
import { CursorAdapter } from '../../../../../src/main/agents/adapters/cursor/adapter'
import { cursorRequest } from '../../../../../src/main/agents/adapters/cursor/client'
import { projectDiscovery } from '../../../../../src/main/agents/adapters/cursor/discovery'
import { cursorTools } from '../../../../../src/main/agents/adapters/cursor/tools'
import { ProviderStore } from '../../../../../src/main/providers/store'
import { modelLoginUrl } from '../../../../../src/main/providers/model-accounts'
import { validateProviderEnvironment } from '../../../../../src/main/providers/environment'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import { testCredentialCipher } from '../../../../support/credential-cipher'

const execute: typeof cursorRequest = (directory, request, options) =>
  cursorRequest(directory, request, options, resolve('test/support/cursor-worker.mjs'))
const apiKey = 'fixture-cursor-custom-key'
const signal = () => AbortSignal.timeout(15000)
const request = () =>
  agentRequest({
    history: 'prior message',
    agent: {
      ...agentRequest().agent,
      provider: { type: 'cursor-api' },
      apiKey,
      model: 'api-fixture',
    },
  })
afterEach(() => vi.unstubAllEnvs())

describe('Cursor adapter', () => {
  it('isolates the SDK, encrypts browser sign-in, restores and forgets only that account', async () => {
    vi.stubEnv('CURSOR_API_KEY', 'other-account')
    vi.stubEnv('CURSOR_BACKEND_URL', 'https://example.invalid')
    vi.stubEnv('GITHUB_TOKEN', 'other-token')
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const account = new CursorAccount(directory, cipher, execute)
    expect((await account.check(signal())).authenticated).toBe(false)
    const hint = vi.fn()
    const open = vi.fn(async (url: string) => {
      modelLoginUrl('cursor', url)
    })
    const status = await account.login(signal(), hint, open)
    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://cursor.com/loginDeepControl?challenge=synthetic',
    )
    expect(hint).toHaveBeenCalledWith({ url: open.mock.calls[0]![0] })
    expect(status.models).toMatchObject([{ id: 'cursor-fixture' }])
    expect(JSON.stringify(status)).not.toContain('fixture-cursor-browser-key')
    expect(await readdir(directory)).toEqual(['account.enc'])
    const path = join(directory, 'account.enc')
    const bytes = Buffer.from(await readFile(path, 'utf8'), 'base64')
    expect(bytes.toString()).not.toContain('fixture-cursor-browser-key')
    const restored = new CursorAccount(directory, cipher, execute)
    expect(await restored.check(signal())).toEqual(status)
    expect((await account.inspect(apiKey, signal())).models).toMatchObject([{ id: 'api-fixture' }])
    const adapter = new CursorAdapter(directory, execute, restored)
    const result = await adapter.invoke(
      agentRequest({
        agent: { ...agentRequest().agent, provider: { type: 'cursor' }, model: 'cursor-fixture' },
      }),
    )
    expect(result.content).toBe('Fixture response.')
    const onEvent = vi.fn()
    const redacted = await adapter.invoke(
      agentRequest({
        prompt: 'redact this key',
        agent: { ...agentRequest().agent, provider: { type: 'cursor' }, model: 'cursor-fixture' },
      }),
      { onEvent },
    )
    expect(redacted.content).toEqual('[redacted]')
    expect(JSON.stringify(onEvent.mock.calls)).not.toContain('fixture-cursor-browser-key')
    const swapped = { ...JSON.parse(cipher.decryptString(bytes)), id: 'different-account' }
    await writeFile(path, cipher.encryptString(JSON.stringify(swapped)).toString('base64'))
    await expect(restored.check(signal())).rejects.toThrow('decrypt')
    await restored.logout(signal())
    expect(await readdir(directory)).toEqual([])
    await expect(
      adapter.invoke(
        agentRequest({ agent: { ...agentRequest().agent, provider: { type: 'cursor' } } }),
      ),
    ).rejects.toThrow('Sign in')
    await adapter.stop()
  }, 30000)

  it('requires secure storage before opening the browser and rejects off-site login links', async () => {
    const call = vi.fn(execute)
    const account = new CursorAccount(
      await temporaryDirectory(),
      { ...testCredentialCipher(), isEncryptionAvailable: () => false },
      call,
    )
    await expect(account.login(signal(), vi.fn(), vi.fn())).rejects.toThrow('plaintext')
    expect(call).not.toHaveBeenCalled()
    expect(() => modelLoginUrl('cursor', 'https://cursor.com.example.invalid/login')).toThrow(
      'untrusted',
    )
  })

  it('keeps API credentials per profile, blocks SDK routing overrides and rejects arbitrary endpoints', async () => {
    const store = new ProviderStore(await temporaryDirectory(), testCredentialCipher())
    const provider = { type: 'cursor-api' } as const
    const saved = await store.save({
      name: 'Cursor key',
      provider,
      environment: [{ name: 'CURSOR_API_KEY', value: apiKey }],
    })
    expect(saved.environmentNames).toEqual(['CURSOR_API_KEY'])
    expect(JSON.stringify(saved)).not.toContain(apiKey)
    expect(await store.resolve({ type: 'profile', id: saved.id })).toMatchObject({
      provider,
      apiKey,
    })
    for (const name of ['CURSOR_BACKEND_URL', 'cursor_website_url', 'CURSOR_SDK_SANDBOX_BINARY']) {
      expect(() =>
        validateProviderEnvironment(provider, { CURSOR_API_KEY: apiKey, [name]: 'invalid' }),
      ).toThrow('reserved')
    }
    const invalid = { ...provider, baseUrl: 'https://example.invalid' }
    await expect(
      store.save({ name: 'Override', provider: invalid, environment: [] }),
    ).rejects.toThrow('Invalid Provider')
  })

  it('lets the SDK select project files on demand without sending the host path or key', async () => {
    const directory = await temporaryDirectory()
    await mkdir(join(directory, 'native'))
    await writeFile(join(directory, 'native', 'guidance.txt'), 'Project guidance')
    const run = vi.fn(execute)
    const runtime = new CursorAdapter(await temporaryDirectory(), run)
    vi.stubEnv('CURSOR_API_KEY', 'other-account')
    await runtime.invoke({
      ...request(),
      directory,
      prompt: 'probe discovery',
      discoverProjectInstructions: true,
    })
    const [, message] = run.mock.calls[0]!
    expect(JSON.stringify(message)).not.toContain(JSON.stringify(directory))
    expect(JSON.stringify(message)).not.toContain(apiKey)
    await runtime.invoke({ ...request(), directory, discoverProjectInstructions: false })
    expect(run.mock.calls[1]![2].project).toBeUndefined()
  })

  it('keeps discovery inside the project and enforces a cumulative read budget', async () => {
    const directory = await temporaryDirectory()
    const project = join(directory, 'project')
    await mkdir(project)
    await writeFile(join(directory, 'outside'), 'private')
    await link(join(directory, 'outside'), join(project, 'linked'))
    await symlink(
      directory,
      join(project, 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const discover = await projectDiscovery(project, signal())
    for (const path of ['/../outside', '/alias/outside', '/linked', '/..\\outside']) {
      expect(await discover({ operation: 'read', path })).toEqual({ kind: 'missing' })
    }
    await writeFile(join(project, 'large'), Buffer.alloc(3 * 1024 * 1024))
    await discover({ operation: 'read', path: '/large' })
    await expect(discover({ operation: 'read', path: '/large' })).rejects.toThrow('4 MiB')
  })

  it('streams a bounded replay with usage and stops an active worker', async () => {
    const directory = await temporaryDirectory()
    const runtime = new CursorAdapter(directory, execute)
    const onEvent = vi.fn()
    const result = await runtime.invoke(request(), { onEvent })
    expect(result.content).toBe('Fixture response.')
    expect(result.reasoning[0]?.content).toBe('Reviewing the request.')
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'delta', content: 'Fixture response.' }),
    )
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'usage',
        usage: expect.objectContaining({ inputTokens: 14 }),
      }),
    )
    const waiting = vi.fn()
    const stopped = expect(
      runtime.invoke({ ...request(), prompt: 'wait indefinitely' }, { onEvent: waiting }),
    ).rejects.toThrow('Stopped')
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled(), { timeout: 8000 })
    await runtime.abort(request().key)
    await stopped
    await runtime.stop()
    expect(await readdir(directory)).toEqual([])
  }, 20000)

  it('fails closed on an unavailable model, missing key or login mismatch', async () => {
    const directory = await temporaryDirectory()
    const runtime = new CursorAdapter(directory, execute)
    const base = request()
    await expect(
      runtime.invoke({ ...base, agent: { ...base.agent, reasoningEffort: 'high' } }),
    ).rejects.toThrow('default reasoning effort')
    await expect(
      runtime.invoke({
        ...base,
        attachments: [{ type: 'blob', data: 'x', mimeType: 'image/png' }],
      }),
    ).rejects.toThrow('image attachments')
    await expect(
      runtime.invoke({ ...base, agent: { ...base.agent, model: 'retired' } }),
    ).rejects.toThrow('unavailable')
    await expect(
      runtime.invoke({ ...base, agent: { ...base.agent, apiKey: undefined } }),
    ).rejects.toThrow('CURSOR_API_KEY')
    await expect(
      runtime.invoke({ ...base, agent: { ...base.agent, provider: { type: 'cursor' } } }),
    ).rejects.toThrow('Choose a Cursor')
    await expect(
      runtime.invoke({ ...base, agent: { ...base.agent, apiKey: 'bad-key' } }),
    ).rejects.toThrow('Cursor authentication failed.')
    expect(await readdir(directory)).toEqual([])
  })

  it('withdraws pending permissions immediately if the SDK cancels a tool call', async () => {
    const directory = await temporaryDirectory()
    const runtime = new CursorAdapter(directory, execute)
    const handler = vi.fn()
    const releaseApprovals = vi.fn()
    const authorize = vi.fn(() => new Promise<never>(() => {}))
    await expect(
      runtime.invoke(
        {
          ...request(),
          prompt: 'withdraw approval',
          access: { readOnly: false, scope: [], managedTools: true, allowedHostTools: ['write'] },
          tools: [{ name: 'write', handler }],
        },
        { authorize, releaseApprovals, signal: signal() },
      ),
    ).rejects.toThrow('Stopped')
    expect(authorize).toHaveBeenCalledOnce()
    expect(releaseApprovals).toHaveBeenCalledOnce()
    expect(handler).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
  })

  it('rejects duplicate, unregistered, invalid, denied and stale tool calls', async () => {
    const handler = vi.fn(async () => 'ok')
    const input = agentRequest({
      access: { readOnly: false, scope: [], managedTools: true, allowedHostTools: ['write'] },
      tools: [
        { name: 'write', handler },
        { name: 'hidden', handler },
      ],
    })
    const controller = new AbortController()
    const bridge = cursorTools(
      input,
      { authorize: async () => ({ kind: 'reject' }) },
      controller.signal,
    )
    expect(bridge.tools.map((tool) => tool.name)).toEqual(['write'])
    const call = { type: 'call', name: 'write', id: '1', args: {} } as const
    expect((await bridge.call(call)).isError).toBe(true)
    expect(() => bridge.call(call)).toThrow('Repeated')
    expect((await bridge.call({ ...call, id: '2', args: { extra: true } })).isError).toBe(true)
    expect((await bridge.call({ ...call, id: '3', name: 'hidden' })).isError).toBe(true)
    controller.abort()
    expect(() => bridge.call({ ...call, id: '4' })).toThrow('Stopped')
    expect(handler).not.toHaveBeenCalled()
  })
})
