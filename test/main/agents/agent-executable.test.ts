import { describe, expect, it, vi } from 'vitest'
import { AgentExecutable } from '../../../src/main/agents/agent-executable'
import type { AgentResult } from '../../../src/main/agents/runtime/interfaces/events'
import type { AgentRuntime } from '../../../src/main/agents/runtime/interfaces/runtime'
import { agentRequest } from '../../support/agent-runtime'

describe('AgentExecutable', () => {
  it('preserves backend lifecycle, invocation options and streamed events', async () => {
    const result: AgentResult = { content: 'answer', messages: [], reasoning: [], warnings: [] }
    const runtime: AgentRuntime = {
      kind: 'fixture',
      connect: vi.fn<AgentRuntime['connect']>(async () => ({
        status: 'ready',
        authenticated: true,
        error: null,
        models: [],
      })),
      invoke: vi.fn(async (_request, options) => {
        options?.onEvent?.({ type: 'message', id: 'answer', content: result.content })
        return result
      }),
      abort: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    }
    const postExecute = vi.fn(async () => {})
    const executable = new AgentExecutable(runtime, { postExecute })
    const request = agentRequest()
    const options = { signal: new AbortController().signal, onEvent: vi.fn() }
    expect(executable.kind).toBe(runtime.kind)
    expect(await executable.invoke(request, options)).toBe(result)
    expect(runtime.invoke).toHaveBeenCalledWith(request, options)
    expect(options.onEvent).toHaveBeenCalledWith({
      type: 'message',
      id: 'answer',
      content: 'answer',
    })
    expect(postExecute).toHaveBeenCalledWith(request, result, options)
    await executable.connect()
    await executable.abort(request.key)
    await executable.stop()
    expect(runtime.connect).toHaveBeenCalledOnce()
    expect(runtime.abort).toHaveBeenCalledWith(request.key)
    expect(runtime.stop).toHaveBeenCalledOnce()
  })
})
