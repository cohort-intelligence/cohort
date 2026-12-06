import { z } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import { defineAgentTool } from '../../../../src/main/agents/runtime/define-tool'

describe('SDK-independent host tool declarations', () => {
  it('exports JSON schema while retaining the host handler and its validation boundary', async () => {
    const parameters = z.object({ name: z.string().trim().min(1) }).strict()
    const handler = vi.fn(async (args: unknown) => parameters.parse(args))
    const tool = defineAgentTool('echo', { description: 'Echo a name', parameters, handler })
    expect(tool.parameters).toMatchObject({
      type: 'object',
      properties: { name: { type: 'string' } },
      additionalProperties: false,
    })
    expect(JSON.stringify(tool.parameters)).not.toContain('toJSONSchema')
    const invocation = { sessionId: 'session', toolCallId: 'tool', toolName: 'echo', arguments: {} }
    expect(await tool.handler!({ name: ' example ' }, invocation)).toEqual({ name: 'example' })
    await expect(tool.handler!({ name: '' }, invocation)).rejects.toThrow()
    expect(handler).toHaveBeenCalledWith({ name: '' }, invocation)
  })
})
