import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isToolResult } from '../../../src/main/tools/interfaces'
import { toolResult } from '../../../src/main/tools/result'
import { toolFixture, fixtureTool, invocation } from './test-support'

describe('Portable tool result normalization', () => {
  it('preserves primitive structured output and pages embedded resource text', async () => {
    const { results, context } = await toolFixture()
    expect(
      await toolResult(
        {
          type: 'tool_result',
          status: 'success',
          content: [],
          structuredContent: 'a string',
        },
        results,
        context.sessionId,
        'tool',
      ),
    ).toMatchObject({ structuredContent: 'a string' })
    const value = await toolResult(
      {
        type: 'tool_result',
        status: 'success',
        content: [
          {
            type: 'resource',
            resource: { uri: 'fixture:///content', text: 'resource text '.repeat(50) },
          },
        ],
      },
      results,
      context.sessionId,
      'tool',
    )
    expect(value.page?.totalPages).toBeGreaterThan(1)
    expect(value.content.every((part) => part.type === 'text')).toBe(true)
  })

  it('rejects invalid result envelopes explicitly', async () => {
    const { runtime, context } = await toolFixture()
    expect(
      isToolResult({
        type: 'tool_result',
        status: 'success',
        content: [{ type: 'text', text: 7 }],
      }),
    ).toBe(false)
    const tool = fixtureTool({
      handler: async () => ({ type: 'tool_result', status: 'success', content: [null] }),
    })
    const result = await runtime.wrap(tool, context)!.handler!({}, invocation())
    if (!isToolResult(result)) throw new Error('Expected a managed result.')
    expect(result.status).toBe('error')
    expect(
      result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
    ).toContain('TOOL_RESULT_INVALID')
  })

  it('counts UTF-8 bytes correctly when appends split a surrogate pair', async () => {
    const { results, context } = await toolFixture()
    const output = results.output(context.sessionId, 'unicode')
    const source = `${'x'.repeat(127)}😀${'y'.repeat(200)}`
    await output.append(source.slice(0, 128))
    await output.append(source.slice(128))
    const result = await output.finish('success')
    const manifest = JSON.parse(
      await readFile(
        join(results.paths.toolResult(context.sessionId, result.page!.resultId), 'manifest.json'),
        'utf8',
      ),
    )
    expect(manifest.bytes).toBe(Buffer.byteLength(source))
  })

  it('revalidates context after human approval and never starts a stale tool action', async () => {
    const { runtime, context } = await toolFixture()
    let changed = false
    context.validateContext = async () => {
      if (changed) throw new Error('Source workspace changed')
    }
    vi.mocked(context.ask!).mockImplementation(async () => {
      changed = true
      return { approved: true, answer: '' }
    })
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const result = await runtime.wrap(tool, context)!.handler!({}, invocation())
    expect(result).toMatchObject({
      status: 'error',
      structuredContent: { message: 'Source workspace changed' },
    })
    expect(tool.handler).not.toHaveBeenCalled()
  })
})
