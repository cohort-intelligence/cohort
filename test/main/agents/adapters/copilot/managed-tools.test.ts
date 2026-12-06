import { sdk, createTestRuntime } from './test-support'
import { describe, expect, it } from 'vitest'
import { temporaryDirectory } from '../../../../support/project'
import type { AgentRequest } from '../../../../../src/main/agents/runtime/interfaces/runtime'
import { copilotToolResult } from '../../../../../src/main/agents/adapters/copilot/tool-result'

describe('Managed Copilot tool boundary', () => {
  it('offers only managed data tools and control primitives, with no native shell/files/MCP bypass', async () => {
    const root = await temporaryDirectory()
    const runtime = createTestRuntime(root)
    const request: AgentRequest = {
      key: 'managed',
      agent: { id: 'member', concurrencyKey: 'member', model: null },
      directory: root,
      systemPrompt: 'Fixture',
      prompt: 'hello',
      history: '',
      sessionContext: 'fixture',
      plugins: [],
      tools: [
        {
          name: 'fixture_lookup',
          handler: async () => ({
            type: 'tool_result',
            status: 'error',
            content: [{ type: 'text', text: 'Failure returned to model' }],
          }),
        },
      ],
      access: {
        managedTools: true,
        readOnly: true,
        scope: [],
        allowedHostTools: ['fixture_lookup'],
      },
    }
    sdk.send = async () => {
      const config = sdk.configs.at(-1)!
      expect(config.availableTools).toEqual([
        'builtin:ask_user',
        'builtin:report_intent',
        'builtin:task_complete',
        'custom:fixture_lookup',
      ])
      for (const toolName of ['builtin:view', 'builtin:bash', 'mcp:unmanaged', 'custom:unknown']) {
        expect(
          await config.hooks!.onPreToolUse!(
            {
              toolName,
              toolArgs: { path: '/outside/source', command: 'test' },
              sessionId: 'native',
              timestamp: new Date(),
              workingDirectory: root,
            },
            { sessionId: 'native' },
          ),
        ).toMatchObject({ permissionDecision: 'deny' })
      }
      expect(
        await config.hooks!.onPreToolUse!(
          {
            toolName: 'custom:fixture_lookup',
            toolArgs: { cwd: '/outside/source' },
            sessionId: 'native',
            timestamp: new Date(),
            workingDirectory: root,
          },
          { sessionId: 'native' },
        ),
      ).toEqual({})
      expect(
        await config.tools![0]!.handler!(
          {},
          {
            sessionId: 'native',
            toolCallId: 'call',
            toolName: 'fixture_lookup',
            arguments: {},
          },
        ),
      ).toMatchObject({ resultType: 'failure', textResultForLlm: 'Failure returned to model' })
    }
    try {
      await runtime.invoke(request)
    } finally {
      await runtime.stop()
    }
  })

  it('translates denial, binary content and page continuation into the native result shape', () => {
    const result = copilotToolResult({
      type: 'tool_result',
      status: 'denied',
      content: [
        { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
        { type: 'text', text: 'Denied' },
      ],
      page: { resultId: 'fixture-id', page: 1, totalPages: 2, nextPage: 2, truncated: false },
    })
    expect(result.resultType).toBe('denied')
    expect(result.textResultForLlm).toContain('page 1/2')
    expect(result.textResultForLlm).toContain('read_tool_result')
    expect(result.binaryResultsForLlm).toEqual([
      { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
    ])
  })
})
