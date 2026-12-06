import { describe, expect, it, vi } from 'vitest'
import type { ToolResult } from '../../../src/main/tools/interfaces'
import { fixtureTool, invocation, toolFixture } from './test-support'
import { ToolResultStore } from '../../../src/main/tools/storage/results'
import { ToolRuntime } from '../../../src/main/tools/runtime'
import { InterruptedRun } from '../../../src/main/agents/runtime/errors'

describe('Unified tool execution', () => {
  it('keeps denied calls out of the before hook and reports their outcome to the after hook', async () => {
    const before = vi.fn(async () => {})
    const after = vi.fn(async () => {})
    const onError = vi.fn(async () => {})
    const { runtime, context } = await toolFixture({ before, after, onError })
    context.ask = vi.fn(async () => ({ approved: false, answer: 'Declined' }))
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const result = await runtime.wrap(tool, context)!.handler!({}, invocation())
    expect(result).toMatchObject({ status: 'denied' })
    expect(tool.handler).not.toHaveBeenCalled()
    expect(before).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(after).toHaveBeenCalledWith(tool, result, expect.anything())
    expect(context.activity).toHaveBeenLastCalledWith(expect.any(String), tool.id, '', 'denied', {
      toolResult: expect.stringContaining('Permission denied'),
    })
  })

  it('preserves cancellation as interruption without invoking outcome hooks or the tool', async () => {
    const after = vi.fn(async () => {})
    const onError = vi.fn(async () => {})
    const { runtime, context, controller } = await toolFixture({ after, onError })
    const tool = fixtureTool()
    controller.abort()
    await expect(runtime.wrap(tool, context)!.handler!({}, invocation())).rejects.toBeInstanceOf(
      InterruptedRun,
    )
    expect(tool.handler).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(context.activity).not.toHaveBeenCalled()
  })

  it('runs internal hooks around the tool and returns readable structured errors to the model', async () => {
    const order: string[] = []
    const before = vi.fn(async () => {
      order.push('before')
    })
    const after = vi.fn(async () => {
      order.push('after')
    })
    const onError = vi.fn(async () => {
      order.push('error')
    })
    const { runtime, context } = await toolFixture({ before, after, onError })
    const tool = fixtureTool({
      handler: async () => {
        order.push('execute')
        return 'answer'
      },
    })
    expect(await runtime.wrap(tool, context)!.handler!({}, invocation())).toMatchObject({
      status: 'success',
      content: [{ type: 'text', text: 'answer' }],
    })
    expect(order).toEqual(['before', 'execute', 'after'])
    const failed = fixtureTool({
      handler: async () => {
        throw new Error('Actionable failure')
      },
    })
    expect(await runtime.wrap(failed, context)!.handler!({}, invocation())).toMatchObject({
      status: 'error',
      structuredContent: { message: 'Actionable failure' },
    })
    expect(onError).toHaveBeenCalledOnce()
    expect(after).toHaveBeenCalledTimes(2)
    expect(after).toHaveBeenLastCalledWith(
      failed,
      expect.objectContaining({ status: 'error' }),
      expect.anything(),
    )
    expect(context.activity).toHaveBeenLastCalledWith(expect.any(String), failed.id, '', 'failed', {
      toolResult: expect.stringContaining('Actionable failure'),
    })
  })

  it('reports failing hooks explicitly and does not execute after a failing before hook', async () => {
    const { runtime, context } = await toolFixture({
      before: async () => {
        throw new Error('before failed')
      },
      onError: async () => {
        throw new Error('error hook failed')
      },
    })
    const tool = fixtureTool()
    const result = (await runtime.wrap(tool, context)!.handler!({}, invocation())) as ToolResult
    expect(tool.handler).not.toHaveBeenCalled()
    expect(result.status).toBe('error')
    expect(JSON.stringify(result)).toContain('before failed')
    expect(JSON.stringify(result)).toContain('error hook failed')
  })

  it('pages long errors and lets the model fetch saved pages without rerunning the action', async () => {
    const { runtime, context, results } = await toolFixture()
    const handler = vi.fn(async () => {
      throw new Error('Long diagnostic '.repeat(80))
    })
    const managed = runtime.wrap(fixtureTool({ handler }), context)!
    const first = (await managed.handler!({}, invocation())) as ToolResult
    expect(first.status).toBe('error')
    expect(first.page).toMatchObject({ page: 1, nextPage: 2 })
    const second = await results.page(context.sessionId, first.page!.resultId, 2)
    expect(second.page?.page).toBe(2)
    expect(handler).toHaveBeenCalledOnce()
  })

  it('preserves binary content and redacts known credentials in returned and saved diagnostics', async () => {
    const { runtime, context } = await toolFixture()
    vi.stubEnv('COHORT_TEST_SECRET', 'fixture-secret-never-publish')
    try {
      const managed = runtime.wrap(
        fixtureTool({
          handler: async () => ({
            type: 'tool_result',
            status: 'success',
            content: [
              { type: 'text', text: 'token=fixture-secret-never-publish' },
              { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
            ],
          }),
        }),
        context,
      )!
      const result = (await managed.handler!(
        { accessToken: 'synthetic-argument-token' },
        invocation(),
      )) as ToolResult
      expect(JSON.stringify(result)).not.toContain('fixture-secret-never-publish')
      expect(result.content).toContainEqual({
        type: 'image',
        mimeType: 'image/png',
        data: 'aW1hZ2U=',
      })
      expect(context.activity).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        expect.any(String),
        '',
        'running',
        { toolArguments: JSON.stringify({ accessToken: '[redacted]' }, null, 2) },
      )
      expect(context.activity).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        expect.any(String),
        '',
        'complete',
        { toolResult: 'token=[redacted]' },
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not apply generic argument or directory policy outside the tool implementation', async () => {
    const { runtime, context } = await toolFixture()
    const tool = fixtureTool({ parameters: { type: 'object', required: ['command'] } })
    await runtime.wrap(tool, context)!.handler!({ directory: '/another/source' }, invocation())
    expect(tool.handler).toHaveBeenCalledWith({ directory: '/another/source' }, expect.anything())
  })

  it('returns explicit errors if an after hook fails without rerunning the action', async () => {
    const { runtime, context } = await toolFixture({
      after: async () => {
        throw new Error('After hook failed')
      },
    })
    const tool = fixtureTool()
    expect(await runtime.wrap(tool, context)!.handler!({}, invocation())).toMatchObject({
      status: 'error',
    })
    expect(tool.handler).toHaveBeenCalledOnce()
  })

  it('still returns an explicit failed diagnostic when storage cannot save the original error', async () => {
    const { paths, grants, context } = await toolFixture()
    const results = new ToolResultStore(paths, {
      pageCharacters: 64,
      resultBytes: 512,
      sessionBytes: 1_024,
    })
    for (const tool of ['first', 'second']) {
      const output = results.output(context.sessionId, tool)
      await output.append('x'.repeat(512))
      await output.finish('success')
    }
    const runtime = new ToolRuntime(results, grants)
    const tool = fixtureTool({
      handler: async () => {
        throw new Error('Deliberate failure '.repeat(5))
      },
    })
    const result = await runtime.wrap(tool, context)!.handler!({}, invocation())
    expect(result).toMatchObject({ status: 'error' })
    expect(JSON.stringify(result)).toContain('Tool output could not be saved')
    expect(JSON.stringify(result)).toContain('quota')
    expect(JSON.stringify(result)).toContain('Deliberate failure')
  })
})
