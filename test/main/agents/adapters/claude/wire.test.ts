import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { agentRequest } from '../../../../support/agent-runtime'
import { anthropicServer } from '../../../../support/anthropic-server'
import { temporaryDirectory } from '../../../../support/project'
import { ClaudeAdapter } from '../../../../../src/main/agents/adapters/claude/adapter'
import type { AgentEvent } from '../../../../../src/main/agents/runtime/interfaces/events'
import type { AgentTool } from '../../../../../src/main/agents/runtime/interfaces/tools'

const token = 'fixture-wire-token'
const nativeTools = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch']

async function run(
  model: string,
  server: Awaited<ReturnType<typeof anthropicServer>>,
  options: {
    handler?: NonNullable<AgentTool['handler']>
    approve?: boolean
    instructions?: 'agents' | 'claude'
  } = {},
) {
  const root = await temporaryDirectory()
  const project = join(root, 'project')
  const runtime = join(root, 'claude[wire]')
  await mkdir(project)
  if (options.instructions) {
    await mkdir(join(project, '.claude'))
    await mkdir(runtime)
    await writeFile(join(runtime, 'CLAUDE.md'), 'Fixture unrelated parent instructions.\n')
    await writeFile(join(runtime, 'outside.md'), 'Fixture outside import must stay private.\n')
    await writeFile(
      join(project, 'AGENTS.md'),
      'Fixture AGENTS project instructions.\n@../outside.md\n',
    )
    await writeFile(
      join(project, '.claude', 'settings.json'),
      '{"language":"Fixture config sentinel"}',
    )
    if (options.instructions === 'claude')
      await writeFile(join(project, 'CLAUDE.md'), 'Fixture CLAUDE project instructions.\n')
  }
  const events: AgentEvent[] = []
  const adapter = new ClaudeAdapter(runtime)
  const request = agentRequest({
    directory: project,
    discoverProjectInstructions: Boolean(options.instructions),
    tools: options.handler
      ? [
          {
            name: 'lookup',
            description: 'Look up a fixture topic.',
            parameters: {
              type: 'object',
              properties: { topic: { type: 'string' } },
              required: ['topic'],
            },
            handler: options.handler,
          },
        ]
      : [],
    access: { readOnly: false, scope: [], allowedHostTools: options.handler ? ['lookup'] : [] },
  })
  request.agent.model = model
  request.agent.provider = { type: 'anthropic', baseUrl: server.url, authType: 'bearer' }
  request.agent.apiKey = token
  try {
    const result = await adapter.invoke(request, {
      onEvent: (event) => events.push(event),
      authorize: async () =>
        options.approve ? { kind: 'approve-once' } : { kind: 'reject', feedback: 'Not now.' },
    })
    expect((await readdir(runtime)).sort()).toEqual(
      options.instructions ? ['CLAUDE.md', 'outside.md'] : [],
    )
    return { result, events }
  } finally {
    await adapter.stop()
  }
}

// These drive the real bundled Claude Code CLI against a loopback endpoint.
// Nothing leaves this machine: the endpoint, token and model are synthetic.
describe('Claude Code traffic to a custom Anthropic-compatible endpoint', () => {
  it.each([true, false])(
    'sends only the selected model and bearer token across a bridged tool turn (approved: %s)',
    async (approve) => {
      const model = 'vendor-wire-model'
      const server = await anthropicServer((_request, index) =>
        index === 1
          ? [
              {
                type: 'tool_use',
                id: 'toolu_fixture_1',
                name: 'mcp__cohort__lookup',
                input: { topic: 'wire' },
              },
            ]
          : [{ type: 'text', text: 'Wire fixture final answer.' }],
      )
      try {
        const handler = vi.fn<NonNullable<AgentTool['handler']>>(async () => 'lookup result')
        const { result, events } = await run(model, server, {
          handler,
          approve,
          instructions: 'agents',
        })
        expect(result.content).toBe('Wire fixture final answer.')
        expect(handler).toHaveBeenCalledTimes(approve ? 1 : 0)
        if (approve) expect(handler.mock.calls[0]![0]).toEqual({ topic: 'wire' })
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'activity',
            label: 'lookup',
            status: approve ? 'complete' : 'denied',
          }),
        )
        // No background, small/fast or subagent model is requested, so a
        // connection needs no tier mapping beyond the Agent's own model.
        expect(server.traffic).toEqual([
          { method: 'POST', path: '/v1/messages', model },
          { method: 'POST', path: '/v1/messages', model },
        ])
        const firstRequest = JSON.stringify(server.requests[0])
        expect(firstRequest).toContain('Fixture AGENTS project instructions.')
        expect(firstRequest).not.toContain('Fixture config sentinel')
        expect(firstRequest).not.toContain('Fixture unrelated parent instructions.')
        expect(firstRequest).not.toContain('Fixture outside import must stay private.')
        for (const entry of server.requests) {
          expect(entry.headers.authorization).toBe(`Bearer ${token}`)
          expect(entry.headers['x-api-key']).toBeUndefined()
          const offered = entry.tools.map((tool) => tool.name)
          expect(offered).toContain('mcp__cohort__lookup')
          expect(offered.filter((name) => nativeTools.includes(name))).toEqual([])
        }
        expect(JSON.stringify(server.requests[1]!.messages)).toContain(
          approve ? 'lookup result' : 'Not now.',
        )
      } finally {
        await server.close()
      }
    },
  )

  it('lets Claude prefer CLAUDE.md over AGENTS.md', async () => {
    const server = await anthropicServer()
    try {
      await run('vendor-wire-model', server, { instructions: 'claude' })
      const request = JSON.stringify(server.requests[0])
      expect(request).toContain('Fixture CLAUDE project instructions.')
      expect(request).not.toContain('Fixture AGENTS project instructions.')
    } finally {
      await server.close()
    }
  })

  it('keeps a [1m] context-window suffix local instead of sending it as the model ID', async () => {
    const server = await anthropicServer()
    try {
      const { result } = await run('vendor-wire-model[1m]', server)
      expect(result.content).toBe('Anthropic fixture completed the requested work.')
      expect(server.traffic).toEqual([
        { method: 'POST', path: '/v1/messages', model: 'vendor-wire-model' },
      ])
    } finally {
      await server.close()
    }
  })
})
