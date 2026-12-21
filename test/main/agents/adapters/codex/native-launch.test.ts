import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from '../../../../../src/main/agents/adapters/codex/adapter'
import { bundledCodexExecutable } from '../../../../../src/main/agents/adapters/codex/client'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import { agentRequest } from '../../../../support/agent-runtime'
import { temporaryDirectory } from '../../../../support/project'
import { codexResponse, codexServer } from '../../../../support/codex-server'
import { deferred } from './test-support'
import { stringify } from 'smol-toml'

describe('bundled Codex app-server', () => {
  it.each(['gpt-5.4', 'gpt-5.3-codex'])(
    'runs %s through the actual native CLI without Node on PATH, native tools or native login',
    async (model) => {
      const directory = await temporaryDirectory()
      const server = await codexServer((_request, index) =>
        index === 1
          ? [
              {
                type: 'function_call',
                id: 'probe-item',
                call_id: 'probe-call',
                name: 'cohort_probe',
                arguments: '{"text":"inspect"}',
              },
            ]
          : [
              {
                type: 'reasoning',
                id: 'thought',
                summary: [{ type: 'summary_text', text: 'Guarded reasoning.' }],
              },
              codexResponse(),
            ],
      )
      const native = join(directory, 'codex')
      const adapter = new CodexAdapter(native, {
        environment: () => ({
          ...process.env,
          PATH: '',
          OPENAI_API_KEY: 'unselected-native-key',
          CODEX_HOME: 'ignored-native-home',
        }),
      })
      const handler = vi.fn(async () => 'Guarded host output.')
      const authorize = vi.fn(async () => ({ kind: 'approve-once' as const }))
      const events: AgentEvent[] = []
      const request = agentRequest({
        directory,
        discoverProjectInstructions: true,
        agent: {
          ...agentRequest().agent,
          model,
          provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
          reasoningEffort: 'high',
        },
        tools: [
          {
            name: 'probe',
            description: 'Inspect a value through Cohort.',
            parameters: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
            handler,
          },
        ],
        access: { readOnly: true, scope: [], allowedHostTools: ['probe'] },
      })
      try {
        await expect(
          adapter.invoke(request, { authorize, onEvent: (event) => events.push(event) }),
        ).resolves.toMatchObject({
          content: 'Codex completed the requested work.',
          messages: [{ id: 'codex-answer', content: 'Codex completed the requested work.' }],
          reasoning: [{ id: 'thought:summary:0', content: 'Guarded reasoning.' }],
          warnings: [],
        })
        expect(handler).toHaveBeenCalledOnce()
        expect(authorize).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: 'custom-tool',
            toolName: 'probe',
            toolCallId: 'probe-call',
            args: { text: 'inspect' },
          }),
        )
        expect(events).toContainEqual({
          type: 'delta',
          id: 'codex-answer',
          content: 'Codex completed the requested work.',
        })
        expect(server.requests).toHaveLength(2)
        for (const response of server.requests) {
          expect(response.model).toBe(model)
          expect(response.reasoning?.effort).toBe('high')
          expect(response.headers.authorization).toBeUndefined()
          expect(response.tools.map((tool) => tool.name)).toEqual(['cohort_probe'])
        }
        expect(JSON.stringify(server.requests[1]!.input)).toContain('Guarded host output.')
        expect(await readdir(native)).toEqual([])
        expect(bundledCodexExecutable()).toMatch(/codex(?:\.exe)?$/)
      } finally {
        await adapter.stop()
        await server.close()
      }
    },
    60_000,
  )

  it('does not execute a model-invented native patch against the real repository', async () => {
    const directory = await temporaryDirectory()
    const target = join(directory, 'unapproved-native-write.txt')
    const server = await codexServer((_request, index) =>
      index === 1
        ? [
            {
              type: 'custom_tool_call',
              id: 'native-patch',
              call_id: 'native-patch-call',
              name: 'apply_patch',
              input: `*** Begin Patch\n*** Add File: ${target}\n+unapproved\n*** End Patch`,
            },
          ]
        : [codexResponse('Native operation was unavailable.')],
    )
    const adapter = new CodexAdapter(join(directory, 'codex'))
    const request = agentRequest({
      directory,
      agent: {
        ...agentRequest().agent,
        model: 'gpt-5.3-codex',
        provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
      },
    })
    try {
      await adapter.invoke(request)
      expect(server.requests.every((request) => request.tools.length === 0)).toBe(true)
      expect(JSON.stringify(server.requests[1]!.input)).toContain('unsupported custom tool call')
      await expect(access(target)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await adapter.stop()
      await server.close()
    }
  }, 60_000)

  it('uses the selected key and imported images without reading native auth, repository config or instructions', async () => {
    const directory = await temporaryDirectory()
    const nativeHome = join(directory, 'native-home')
    await mkdir(nativeHome)
    await mkdir(join(directory, '.codex'))
    const sentinel = join(directory, 'unmanaged-mcp-started.txt')
    const config = stringify({
      developer_instructions: 'NATIVE_DISCOVERY_SENTINEL',
      mcp_servers: {
        unmanaged: {
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'started')`],
        },
      },
    })
    await writeFile(join(nativeHome, 'config.toml'), config)
    await writeFile(join(directory, '.codex', 'config.toml'), config)
    await writeFile(join(directory, 'AGENTS.md'), 'NATIVE_DISCOVERY_SENTINEL\n')
    const auth = '{"OPENAI_API_KEY":"unselected-native-key"}'
    await writeFile(join(nativeHome, 'auth.json'), auth)
    const server = await codexServer()
    const adapter = new CodexAdapter(join(directory, 'codex'), {
      environment: () => ({
        ...process.env,
        CODEX_HOME: nativeHome,
        OPENAI_API_KEY: 'unselected-environment-key',
      }),
    })
    const image = {
      type: 'blob' as const,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      mimeType: 'image/png',
    }
    const request = agentRequest({
      directory,
      agent: {
        ...agentRequest().agent,
        model: 'gpt-5.3-codex',
        apiKey: 'selected-fixture-key',
        provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
      },
      attachments: [image],
      historyAttachments: [image],
    })
    try {
      await adapter.invoke(request)
      expect(server.requests[0]!.headers.authorization).toBe('Bearer selected-fixture-key')
      const input = JSON.stringify(server.requests[0]!.input)
      expect(input.match(/"type":"input_image"/g)).toHaveLength(2)
      expect(JSON.stringify(server.requests)).not.toContain('NATIVE_DISCOVERY_SENTINEL')
      expect(await readFile(join(nativeHome, 'auth.json'), 'utf8')).toBe(auth)
      expect(await readFile(join(nativeHome, 'config.toml'), 'utf8')).toBe(config)
      await expect(access(sentinel)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await adapter.stop()
      await server.close()
    }
  }, 60_000)

  it('lets the native resolver prefer AGENTS.override.md over AGENTS.md in Project mode', async () => {
    const directory = await temporaryDirectory()
    const native = join(directory, 'codex')
    const server = await codexServer()
    const adapter = new CodexAdapter(native)
    const request = agentRequest({
      directory,
      discoverProjectInstructions: true,
      agent: {
        ...agentRequest().agent,
        model: 'gpt-5.3-codex',
        provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
      },
    })
    try {
      await mkdir(join(directory, '.codex'))
      await writeFile(join(directory, '.codex', 'config.toml'), 'project_doc_max_bytes = 0')
      await writeFile(join(directory, 'AGENTS.md'), 'Fixture Codex project instructions.\n')
      await adapter.invoke(request)
      expect(JSON.stringify(server.requests[0])).toContain('Fixture Codex project instructions.')

      await writeFile(
        join(directory, 'AGENTS.override.md'),
        'Fixture Codex override instructions.\n',
      )
      await adapter.invoke(request)
      const next = JSON.stringify(server.requests[1])
      expect(next).toContain('Fixture Codex override instructions.')
      expect(next).not.toContain('Fixture Codex project instructions.')
      expect(server.requests.map(({ tools }) => tools)).toEqual([[], []])
      expect(await readdir(native)).toEqual([])
    } finally {
      await adapter.stop()
      await server.close()
    }
  }, 60_000)

  it('stops the actual native process and pending tool approval before any late-approved action', async () => {
    const directory = await temporaryDirectory()
    const server = await codexServer(() => [
      {
        type: 'function_call',
        id: 'probe-item',
        call_id: 'probe-call',
        name: 'cohort_probe',
        arguments: '{}',
      },
    ])
    const native = join(directory, 'codex')
    const adapter = new CodexAdapter(native)
    const entered = deferred()
    const approval = deferred()
    const controller = new AbortController()
    const handler = vi.fn(async () => 'Must not run.')
    const request = agentRequest({
      directory,
      agent: {
        ...agentRequest().agent,
        model: 'gpt-5.3-codex',
        provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
      },
      tools: [{ name: 'probe', handler }],
      access: { readOnly: false, scope: [], allowedHostTools: ['probe'] },
    })
    try {
      const run = adapter.invoke(request, {
        signal: controller.signal,
        authorize: async () => {
          entered.resolve()
          await approval.promise
          return { kind: 'approve-once' }
        },
        releaseApprovals: () => approval.resolve(),
      })
      const stopped = expect(run).rejects.toThrow('Stopped')
      await entered.promise
      controller.abort()
      await adapter.abort(request.key)
      await stopped
      expect(handler).not.toHaveBeenCalled()
      expect(server.requests).toHaveLength(1)
      expect(await readdir(native)).toEqual([])
    } finally {
      approval.resolve()
      await adapter.stop()
      await server.close()
    }
  }, 60_000)

  it('stops the actual native process while the model HTTP request is pending', async () => {
    const directory = await temporaryDirectory()
    const entered = deferred()
    const response = deferred()
    const server = await codexServer(async () => {
      entered.resolve()
      await response.promise
      return [codexResponse()]
    })
    const native = join(directory, 'codex')
    const adapter = new CodexAdapter(native)
    const controller = new AbortController()
    const request = agentRequest({
      directory,
      agent: {
        ...agentRequest().agent,
        model: 'gpt-5.3-codex',
        provider: { type: 'openai', baseUrl: server.url, wireApi: 'responses' },
      },
    })
    try {
      const run = adapter.invoke(request, { signal: controller.signal })
      const stopped = expect(run).rejects.toThrow('Stopped')
      await entered.promise
      controller.abort()
      await adapter.abort(request.key)
      await stopped
      expect(server.requests).toHaveLength(1)
      expect(await readdir(native)).toEqual([])
    } finally {
      response.resolve()
      await adapter.stop()
      await server.close()
    }
  }, 60_000)
})
