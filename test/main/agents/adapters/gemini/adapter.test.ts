import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GeminiAccount } from '../../../../../src/main/agents/adapters/gemini/account'
import { GeminiAdapter } from '../../../../../src/main/agents/adapters/gemini/adapter'
import { GEMINI_ENDPOINT } from '../../../../../src/shared/model-provider'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'

const launch = vi.hoisted(() => ({ executable: '', scenario: '', trace: '' }))
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: (executable: string, args: string[], options: Parameters<typeof actual.spawn>[2]) =>
      executable === launch.executable
        ? actual.spawn(
            process.execPath,
            [
              resolve('test', 'support', 'antigravity-cli.cjs'),
              launch.scenario,
              launch.trace,
              ...args,
            ],
            options,
          )
        : actual.spawn(executable, args, options),
  }
})

afterEach(() => vi.unstubAllEnvs())

async function fixture() {
  const directory = await temporaryDirectory()
  launch.executable = join(directory, process.platform === 'win32' ? 'agy.exe' : 'agy')
  launch.scenario = join(directory, 'scenario.json')
  launch.trace = join(directory, 'trace.jsonl')
  await writeFile(launch.executable, '', { mode: 0o700 })
  await writeFile(launch.trace, '')
  const scenario = (settings: object) => writeFile(launch.scenario, JSON.stringify(settings))
  await scenario({})
  const path = Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
  vi.stubEnv(path, `${directory}${delimiter}${process.env[path] ?? ''}`)
  vi.stubEnv('GEMINI_API_KEY', 'unselected-key')
  vi.stubEnv('AGY_ADC_AUTH', 'true')
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', 'unselected-credentials')
  const profile = join(directory, 'gemini')
  const account = new GeminiAccount(profile)
  const adapter = new GeminiAdapter(profile)
  const signal = new AbortController().signal
  const request = agentRequest({
    directory,
    agent: {
      ...agentRequest().agent,
      provider: { type: 'gemini' },
      model: 'gemini-4-hydrogen',
    },
    history: 'Conversation to replay',
    prompt: '/logout is literal text in this conversation',
    attachments: [{ type: 'blob', mimeType: 'image/png', data: 'dGVzdA==' }],
  })
  return { account, adapter, profile, scenario, signal, request }
}

async function trace() {
  return (await readFile(launch.trace, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function latch() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

describe('Gemini API key preview over Antigravity ACP', () => {
  it('authenticates explicitly in a fresh profile instead of reusing the signed-in account', async () => {
    const { account, adapter, profile, request, scenario, signal } = await fixture()
    await account.login(signal)
    const nativeFiles = await readdir(profile)
    const apiKey = 'synthetic-selected-gemini-key'
    request.agent = {
      ...request.agent,
      provider: { type: 'gemini-api', baseUrl: GEMINI_ENDPOINT },
      apiKey,
      environment: { GEMINI_API_KEY: apiKey, COHORT_FIXTURE_SETTING: 'api connection only' },
    }

    await scenario({ apiKey, reply: 'Gemini used the explicitly configured API key.' })
    const result = await adapter.invoke(request)
    expect(result.content).toBe('Gemini used the explicitly configured API key.')
    const calls = await trace()
    expect(calls.filter(({ method }) => method === 'authenticate')).toEqual([
      { method: 'authenticate', params: { methodId: 'oauth-personal' } },
      { method: 'authenticate', params: { methodId: 'gemini-api-key' } },
    ])
    expect(JSON.stringify(calls)).not.toContain(apiKey)

    await scenario({ apiKey, noApiAuth: true })
    await expect(adapter.invoke(request)).rejects.toThrow('does not offer Gemini API Key')
    expect((await trace()).slice(calls.length).map(({ method }) => method)).toEqual(['initialize'])
    await scenario({})
    expect(await account.check(signal)).toMatchObject({ authenticated: true })
    expect(await readdir(profile)).toEqual(nativeFiles)
  })
})

describe('Gemini subscription account over Antigravity ACP', () => {
  it('checks explicit personal sign-in, selects the live catalogue model, streams and verifies logout', async () => {
    const { account, adapter, profile, request, signal } = await fixture()
    expect(await account.check(signal)).toMatchObject({ status: 'disconnected' })
    await expect(adapter.invoke(request)).rejects.toThrow('Sign in to Google Gemini')
    expect(await trace()).toEqual([])

    const connected = await account.login(signal)
    expect(connected).toMatchObject({
      status: 'ready',
      authenticated: true,
      models: [
        { id: 'gemini-4-argon', name: 'Gemini 4 Argon', isDefault: true },
        { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      ],
    })
    expect(JSON.stringify(connected)).not.toContain('fixture-only-secret')
    expect(await new GeminiAccount(profile).check(signal)).toEqual(connected)
    const onEvent = vi.fn()
    const authorize = vi.fn()
    const result = await adapter.invoke(request, { onEvent, authorize })
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'delta', content: 'Gemini replied through ' }),
    )
    expect(result.content).toBe('Gemini replied through the subscription account.')
    expect(authorize).not.toHaveBeenCalled()
    const calls = await trace()
    expect(calls.filter(({ method }) => method === 'session/prompt')).toEqual([
      expect.objectContaining({
        params: {
          sessionId: 'fixture-session',
          prompt: [
            {
              type: 'text',
              text: expect.stringMatching(/Conversation to replay[\s\S]*\/logout is literal text/),
            },
            { type: 'image', mimeType: 'image/png', data: 'dGVzdA==' },
          ],
        },
      }),
    ])
    expect(await account.logout(signal)).toMatchObject({ status: 'disconnected', models: [] })
    expect(await trace()).toEqual([
      ...calls,
      expect.objectContaining({ method: 'initialize' }),
      { method: 'logout', params: {} },
      expect.objectContaining({ method: 'initialize' }),
      expect.objectContaining({ method: 'session/new' }),
    ])
    await expect(adapter.invoke(request)).rejects.toThrow('Sign in to Google Gemini')
    expect(await readdir(profile)).toEqual(['profile'])
  })

  it('cancels browser login, reaps the CLI and never marks the account connected', async () => {
    const { account, profile, scenario, signal } = await fixture()
    await scenario({ waitForLogin: true })
    const controller = new AbortController()
    const login = expect(account.login(controller.signal)).rejects.toThrow('Stopped by the user')
    await vi.waitFor(
      async () => {
        expect(await trace()).toContainEqual({
          method: 'authenticate',
          params: { methodId: 'oauth-personal' },
        })
      },
      { timeout: 5000 },
    )
    controller.abort()
    await login
    expect(await account.check(signal)).toMatchObject({ status: 'disconnected' })
    expect(await readdir(profile)).toEqual(['profile'])
  })

  it('cancels an active ACP turn and releases its scratch directory', async () => {
    const { account, adapter, profile, request, scenario, signal } = await fixture()
    await account.login(signal)
    await scenario({ waitForReply: true })
    const onEvent = vi.fn()
    const result = expect(adapter.invoke(request, { onEvent })).rejects.toThrow(
      'Stopped by the user',
    )
    await vi.waitFor(
      () => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'delta' })),
      { timeout: 5000 },
    )
    await adapter.abort(request.key)
    await result
    expect(await trace()).toContainEqual({
      method: 'session/cancel',
      params: { sessionId: 'fixture-session' },
    })
    expect(await readdir(profile)).toEqual(['personal-sign-in', 'profile'])
  })

  it('rejects concurrent invocations for the same agent concurrencyKey across conversations', async () => {
    const { account, adapter, request, scenario, signal } = await fixture()
    await account.login(signal)
    await scenario({ waitForReply: true })
    const onEvent = vi.fn()
    const first = expect(adapter.invoke(request, { onEvent })).rejects.toThrow(
      'Stopped by the user',
    )
    await vi.waitFor(
      () => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'delta' })),
      { timeout: 5000 },
    )
    await expect(adapter.invoke({ ...request, key: 'second-conversation' })).rejects.toThrow(
      'This Agent already has an active invocation.',
    )
    await adapter.abort(request.key)
    await first
  })

  it('exposes native project rules and only the private, cohort-managed MCP connection', async () => {
    const { account, adapter, request, scenario, signal } = await fixture()
    await account.login(signal)
    const handler = vi.fn(async () => 'Managed result')
    const blocked = vi.fn()
    request.tools = [
      { name: 'managed', handler },
      { name: 'hidden', handler: blocked },
    ]
    request.access.allowedHostTools = ['managed']
    await expect(adapter.invoke(request)).rejects.toThrow('must run through cohort ToolRuntime')
    request.access.managedTools = true
    request.discoverProjectInstructions = true
    const instructions = {
      'AGENTS.md': 'Fixture Antigravity project instructions.\n',
      'GEMINI.md': 'Fixture Antigravity Gemini instructions.\n',
      [join('.agents', 'rules', 'testing.md')]: '---\ntrigger: always_on\n---\nFixture rule.\n',
    }
    await mkdir(join(request.directory, '.agents', 'rules'), { recursive: true })
    for (const [path, content] of Object.entries(instructions))
      await writeFile(join(request.directory, path), content)
    await writeFile(join(request.directory, '.agents', 'mcp_config.json'), '{"mcpServers":{}}')
    const authorize = vi.fn(async () => ({ kind: 'approve-once' as const }))
    await scenario({
      checkLocalEndpoint: true,
      toolCalls: [{ name: 'managed', expectText: 'Managed result' }],
      instructions,
    })
    await expect(adapter.invoke(request, { authorize })).resolves.toMatchObject({
      content: 'Gemini replied through the subscription account.',
    })
    const calls = await trace()
    expect(calls).toContainEqual({ method: 'fixture/tools', tools: ['managed'] })
    expect(JSON.stringify(calls)).not.toContain('Fixture Antigravity project instructions.')
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: 'custom-tool',
        toolName: 'managed',
      }),
    )
    expect(handler).toHaveBeenCalledOnce()
    expect(blocked).not.toHaveBeenCalled()
    const session = calls.find(
      ({ method, params }) => method === 'session/new' && params.mcpServers.length,
    )
    expect(await fetch(session.params.mcpServers[0].url).catch(() => 'closed')).toBe('closed')
  })

  it('does not silently drop requested tools when the CLI lacks HTTP MCP or never connects', async () => {
    const { account, adapter, request, scenario, signal } = await fixture()
    await account.login(signal)
    request.tools = [{ name: 'managed', handler: vi.fn() }]
    request.access = { ...request.access, managedTools: true, allowedHostTools: ['managed'] }
    await scenario({ noHttpMcp: true })
    await expect(adapter.invoke(request)).rejects.toThrow('supporting HTTP MCP for ACP')
    expect((await trace()).map(({ method }) => method)).not.toContain('session/prompt')
    await scenario({ skipMcpConnect: true })
    await expect(adapter.invoke(request)).rejects.toThrow('did not connect to cohort tools')
  })

  it('does not register a bridge for Instant, even when a prepared tool has been supplied', async () => {
    const { account, adapter, request, signal } = await fixture()
    await account.login(signal)
    const handler = vi.fn()
    request.tools = [{ name: 'managed', handler }]
    request.access = { ...request.access, managedTools: true, allowedHostTools: ['managed'] }
    request.tooling = {
      enabled: false,
      sessionId: 'instant',
      settings: { builtins: [], permissions: {} },
    }
    await adapter.invoke(request)
    expect(handler).not.toHaveBeenCalled()
    expect((await trace()).filter(({ method }) => method === 'session/new')).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ mcpServers: [] }) }),
      expect.objectContaining({ params: expect.objectContaining({ mcpServers: [] }) }),
    ])
  })

  it('cancels and drains active host tools before closing their bridge', async () => {
    const { account, adapter, request, scenario, signal } = await fixture()
    await account.login(signal)
    request.access = { ...request.access, managedTools: true, allowedHostTools: ['managed'] }
    const cancelled = latch()
    const allowCleanup = latch()
    const started = latch()
    request.tools = [
      {
        name: 'managed',
        handler: (_args, invocation) =>
          new Promise<void>((resolve) => {
            invocation.signal!.addEventListener(
              'abort',
              () => {
                cancelled.release()
                void allowCleanup.promise.then(resolve)
              },
              { once: true },
            )
            started.release()
          }),
      },
    ]
    await scenario({ toolCalls: [{ name: 'managed' }] })
    const result = expect(
      adapter.invoke(request, {
        authorize: async () => ({ kind: 'approve-once' }),
      }),
    ).rejects.toThrow('Stopped by the user')
    await started.promise
    const finished = vi.fn()
    const stopped = adapter.abort(request.key).then(finished)
    try {
      await cancelled.promise
      expect(finished).not.toHaveBeenCalled()
    } finally {
      allowCleanup.release()
    }
    await Promise.all([result, stopped])
    expect(finished).toHaveBeenCalledOnce()
  })

  it('rejects a model change or sign-out that the CLI does not apply and reports quota failures without CLI diagnostics', async () => {
    const { account, adapter, scenario, signal, request } = await fixture()
    await account.login(signal)
    await scenario({ keepModel: true })
    await expect(adapter.invoke(request)).rejects.toThrow(
      'did not select the requested Gemini model',
    )
    expect((await trace()).map(({ method }) => method)).not.toContain('session/prompt')
    await scenario({ quota: true, keepLogin: true })
    await expect(adapter.invoke(request)).rejects.toThrow(
      /^The Google Gemini account has reached its quota or rate limit\.$/,
    )
    await expect(account.logout(signal)).rejects.toThrow('still signed in')
    expect(await account.check(signal)).toMatchObject({ status: 'ready' })
  })
})
