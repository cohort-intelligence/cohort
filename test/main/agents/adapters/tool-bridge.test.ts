import { describe, expect, it } from 'vitest'
import {
  BRIDGE_TOOL_NAME,
  InFlightTracker,
  parseBridgeToolSchema,
} from '../../../../src/main/agents/adapters/tool-bridge'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('parseBridgeToolSchema', () => {
  it('parses valid object schemas and defaults omitted parameters to an empty strict object', () => {
    expect(BRIDGE_TOOL_NAME.test('valid_tool-1')).toBe(true)

    const parsed = parseBridgeToolSchema(
      {
        name: 'inspect',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', minLength: 1 } },
          required: ['path'],
          additionalProperties: false,
        },
      },
      'Fixture',
    )
    expect(parsed.schema.parse({ path: 'README.md' })).toEqual({ path: 'README.md' })
    expect(parsed.inputSchema).toMatchObject({
      type: 'object',
      required: ['path'],
      additionalProperties: false,
    })

    const defaulted = parseBridgeToolSchema({ name: 'ping' }, 'Fixture')
    expect(defaulted.schema.parse({})).toEqual({})
    expect(() => defaulted.schema.parse({ extra: true })).toThrow()
  })

  it('rejects invalid tool names and non-object JSON schemas with the adapter label', () => {
    expect(() => parseBridgeToolSchema({ name: 'bad:name' }, 'Claude Code')).toThrow(
      'Claude Code cannot bridge invalid tool name "bad:name".',
    )
    expect(() => parseBridgeToolSchema({ name: '' }, 'Codex')).toThrow(
      'Codex cannot bridge invalid tool name "".',
    )
    expect(() => parseBridgeToolSchema({ name: 'a'.repeat(65) }, 'Gemini')).toThrow(
      'Gemini cannot bridge invalid tool name',
    )
    expect(() =>
      parseBridgeToolSchema({ name: 'scalar', parameters: { type: 'string' } }, 'Codex'),
    ).toThrow('Codex tool "scalar" requires an object JSON Schema.')
  })
})

describe('InFlightTracker', () => {
  it('tracks in-flight promises and drains both resolved and rejected tasks', async () => {
    const tracker = new InFlightTracker<string>()
    const ok = deferred<string>()
    const fail = deferred<string>()

    const trackedOk = tracker.track(ok.promise)
    const trackedFail = tracker.track(fail.promise)
    const handledFail = expect(trackedFail).rejects.toThrow('boom')
    expect(tracker.size).toBe(2)

    let drained = false
    const draining = tracker.drain().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)

    ok.resolve('done')
    fail.reject(new Error('boom'))
    await draining
    expect(drained).toBe(true)
    expect(tracker.size).toBe(0)
    await expect(trackedOk).resolves.toBe('done')
    await handledFail
  })
})
