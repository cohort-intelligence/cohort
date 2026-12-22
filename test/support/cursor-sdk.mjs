import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const scenario = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : {}
const loginKey = 'fixture-cursor-browser-key'
const profileKey = 'fixture-cursor-custom-key'
export class NetworkError extends Error {}
export class AuthenticationError extends Error {}
export class RateLimitError extends Error {}
export class JsonlLocalAgentStore {}
export const emptyFs = () => 'empty'
export class FileNotFoundError extends Error {}
export const tempFs = (files) => ({
  async *list() {
    for (const path of Object.keys(files)) yield { path, kind: 'file' }
  },
})
export const readOnlyFs = (fs) => fs

assert.equal(process.env.CURSOR_BACKEND_URL, undefined)
assert.equal(process.env.GITHUB_TOKEN, undefined)
assert.ok(!JSON.stringify(process.argv).includes(loginKey))
assert.ok(!JSON.stringify(process.argv).includes(profileKey))
assert.equal(process.env.HOME, process.env.USERPROFILE)

function model(apiKey) {
  assert.equal(process.env.CURSOR_API_KEY, apiKey === loginKey ? undefined : apiKey)
  if (apiKey === loginKey) return { id: 'cursor-fixture', displayName: 'Composer · Test' }
  if (apiKey === profileKey) return { id: 'api-fixture', displayName: 'Composer · API' }
  throw new AuthenticationError('Invalid key ' + apiKey)
}
export const Cursor = {
  auth: {
    async login(options) {
      assert.equal(process.env.CURSOR_API_KEY, undefined)
      assert.equal(options.store, null)
      await options.openBrowser('https://cursor.com/loginDeepControl?challenge=synthetic')
      if (scenario.hold) await new Promise(() => {})
      return { apiKey: loginKey }
    },
  },
  async me({ apiKey }) {
    model(apiKey)
  },
  models: {
    async list({ apiKey }) {
      return [model(apiKey)]
    },
  },
}
export const Agent = {
  async create(options) {
    const { apiKey, tools, local } = options
    assert.equal(options.model.id, model(apiKey).id)
    assert.equal(local.enableAgentRetries, false)
    assert.equal(local.cwd, process.cwd())
    if (local.fs === 'empty') {
      assert.deepEqual(local.settingSources, [])
      assert.ok(!scenario.instructions)
    } else {
      assert.deepEqual(local.settingSources, ['project'])
      for (const [path, text] of Object.entries(scenario.instructions ?? {})) {
        assert.equal(await local.fs.read(path), text)
      }
    }
    assert.ok(local.store instanceof JsonlLocalAgentStore)
    assert.equal(options.mcpServers, undefined)
    assert.deepEqual(tools, Object.keys(local.customTools).length ? ['mcp'] : [])
    assert.equal((await local.onToolApproval({ kind: 'shell' })).kind, 'rejected')
    return {
      async send(prompt, { onDelta }) {
        if (prompt.includes('probe discovery')) {
          assert.equal((await local.fs.stat('/native')).kind, 'directory')
          const entries = await Array.fromAsync(local.fs.list('/native'))
          assert.deepEqual(
            entries.map((entry) => entry.path),
            ['/native/guidance.txt'],
          )
          assert.equal(await local.fs.read(entries[0].path), 'Project guidance')
          await assert.rejects(local.fs.read('/../outside'), FileNotFoundError)
        }
        assert.match(prompt, /Agent instructions:/)
        assert.match(prompt, /Message from cohort:/)
        if (prompt.includes('Earlier messages')) assert.match(prompt, /prior message/)
        return {
          async wait() {
            await onDelta({ update: { type: 'thinking-delta', text: 'Reviewing the request.' } })
            if (prompt.includes('wait indefinitely')) await new Promise(() => {})
            if (prompt.includes('withdraw approval')) {
              const controller = new AbortController()
              setTimeout(() => controller.abort(), 200)
              await local.customTools.write.execute(
                {},
                { toolCallId: 'pending', signal: controller.signal },
              )
            }
            for (const [index, call] of (scenario.calls ?? []).entries()) {
              const tool = local.customTools[call.name]
              assert.equal(tool?.inputSchema.type, 'object')
              const output = await tool.execute(call.args, { toolCallId: 'call-' + index })
              assert.equal(output.isError, call.isError ?? false)
              if (call.contains) assert.ok(JSON.stringify(output.content).includes(call.contains))
              if (call.nextPageContains) {
                const first = output.content.map((item) => item.text).join('\n')
                const id = first.match(
                  /read_tool_result\(\{ resultId: "([a-f0-9-]+)", page: 2 \}\)/,
                )?.[1]
                assert.ok(id)
                assert.ok(!first.includes(call.nextPageContains))
                const second = await local.customTools.read_tool_result.execute(
                  { resultId: id, page: 2 },
                  { toolCallId: 'page-' + index },
                )
                assert.equal(second.isError, false)
                assert.ok(JSON.stringify(second.content).includes(call.nextPageContains))
              }
            }
            if (prompt.includes('redact this key')) {
              await onDelta({ update: { type: 'text-delta', text: apiKey.slice(0, 9) } })
              await onDelta({ update: { type: 'text-delta', text: apiKey.slice(9) } })
              return { status: 'finished', result: apiKey }
            }
            const result = scenario.reply ?? 'Fixture response.'
            await onDelta({ update: { type: 'text-delta', text: result } })
            return {
              status: 'finished',
              result,
              usage: { inputTokens: 14, outputTokens: 5, cacheReadTokens: 2 },
            }
          },
          async cancel() {},
        }
      },
      async [Symbol.asyncDispose]() {},
    }
  },
}
