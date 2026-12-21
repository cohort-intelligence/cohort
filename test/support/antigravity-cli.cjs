const assert = require('node:assert/strict')
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { dirname, join, relative } = require('node:path')
const { createInterface } = require('node:readline')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js')

const [scenarioPath, tracePath, command, ...flags] = process.argv.slice(2)
const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
const value = (key) => flags.find((flag) => flag.startsWith(`--${key}=`)).slice(key.length + 3)
const profile = value('gemini-dir')
const settings = JSON.parse(readFileSync(join(profile, value('app-data-dir'), 'settings.json')))
const worker = flags.includes('--process-per-session')
const login = join(profile, 'fixture-login')
const sessionId = 'fixture-session'
const api = typeof scenario.apiKey === 'string'

assert.equal(command, 'acp')
assert(flags.includes('--include-default-customizations=false'))
assert(flags.includes('--disable-telemetry'))
assert(flags.includes('--sandbox'))
assert.equal(settings.toolPermission, 'strict')
assert.equal(settings.allowNonWorkspaceAccess, false)
assert.equal(settings.useG1Credits, false)
assert.equal(settings.modelProvider, api ? 'gemini' : undefined)
assert.deepEqual(JSON.parse(readFileSync(join(profile, 'config', 'mcp_config.json'))), {
  mcpServers: {},
})
assert.deepEqual(settings.permissions.allow, ['mcp(cohort/*)'])
for (const action of [
  'command',
  'unsandboxed',
  'read_file',
  'write_file',
  'read_url',
  'execute_url',
  'download_url',
])
  assert(settings.permissions.deny.includes(`${action}(*)`))
for (const key of ['GOOGLE_API_KEY', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS'])
  assert.equal(process.env[key], undefined, `${key} must not be inherited`)
assert.equal(process.env.GEMINI_API_KEY, scenario.apiKey)
if (api) {
  assert.equal(existsSync(login), false)
  assert.equal(process.env.GOOGLE_GEMINI_BASE_URL, 'https://generativelanguage.googleapis.com')
  assert.equal(process.env.COHORT_FIXTURE_SETTING, 'api connection only')
}

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
const response = (id, result = {}) => send({ id, result })
const failure = (id, code, message) => send({ id, error: { code, message } })
let current = 'gemini-4-argon'
let prompt
let cancelled = false
let authenticatedWithKey = false
let mcp
const record = (value) => appendFileSync(tracePath, `${JSON.stringify(value)}\n`)
async function connect(server) {
  assert.equal(server.name, 'cohort')
  assert.equal(server.type, 'http')
  const url = new URL(server.url)
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.pathname, '/mcp')
  const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]))
  assert.match(headers.Authorization, /^Bearer [A-Za-z0-9_-]{43}$/)
  if (scenario.checkLocalEndpoint) {
    assert.equal((await fetch(url)).status, 403)
    assert.equal(
      (await fetch(url, { headers: { ...headers, Origin: 'http://127.0.0.1' } })).status,
      403,
    )
  }
  mcp = new Client({ name: 'fixture', version: '1.0.0' })
  await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
  const { tools } = await mcp.listTools()
  record({ method: 'fixture/tools', tools: tools.map(({ name }) => name) })
}
const catalogue = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current,
    options: [
      { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
      { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
    ],
  },
]
const update = (text) =>
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  })

const input = createInterface({ input: process.stdin })
input.on('close', () => void mcp?.close())
input.on('line', async (line) => {
  const message = JSON.parse(line)
  assert.equal(message.jsonrpc, '2.0')
  const { id, method, params } = message
  if (method) {
    const traceParams =
      method === 'session/new'
        ? {
            ...params,
            mcpServers: params.mcpServers.map(({ headers: _headers, ...server }) => server),
          }
        : params
    record({ method, params: traceParams })
  }
  switch (method) {
    case 'initialize':
      assert.deepEqual(params.clientCapabilities, {})
      response(id, {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' },
        agentCapabilities: {
          auth: { logout: {} },
          promptCapabilities: { image: true },
          ...(!scenario.noHttpMcp && { mcpCapabilities: { http: true } }),
        },
        ...(!existsSync(login)
          ? {
              authMethods: [
                ...(!scenario.noApiAuth ? [{ id: 'gemini-api-key' }] : []),
                { id: 'oauth-personal' },
              ],
            }
          : {}),
      })
      break
    case 'authenticate':
      assert.deepEqual(params, { methodId: api ? 'gemini-api-key' : 'oauth-personal' })
      if (api) authenticatedWithKey = true
      else {
        if (scenario.waitForLogin) break
        writeFileSync(login, 'fixture-only-secret')
      }
      response(id)
      break
    case 'logout':
      if (!scenario.keepLogin) rmSync(login, { force: true })
      response(id)
      break
    case 'session/new':
      assert.equal(params.cwd, process.cwd())
      assert(!relative(dirname(profile), params.cwd).startsWith('..'))
      assert.equal(params.mcpServers.length, worker ? 1 : 0)
      assert(existsSync(join(params.cwd, '.git', 'HEAD')))
      assert(!existsSync(join(params.cwd, '.agents', 'mcp_config.json')))
      if (scenario.instructions) {
        for (const [path, text] of Object.entries(scenario.instructions))
          assert.equal(readFileSync(join(params.cwd, path), 'utf8'), text)
      } else {
        assert(!existsSync(join(params.cwd, 'AGENTS.md')))
      }
      if (!(api ? authenticatedWithKey : existsSync(login)))
        failure(id, -32000, 'Authentication required')
      else {
        if (worker && !scenario.skipMcpConnect) await connect(params.mcpServers[0])
        response(id, { sessionId, configOptions: scenario.emptyCatalogue ? [] : catalogue() })
      }
      break
    case 'session/set_config_option':
      assert.equal(params.sessionId, sessionId)
      assert.equal(params.configId, 'model')
      assert(catalogue()[0].options.some(({ value }) => value === params.value))
      if (!scenario.keepModel) current = params.value
      response(id, { configOptions: catalogue() })
      break
    case 'session/prompt':
      assert.equal(params.sessionId, sessionId)
      assert.equal(current, 'gemini-4-hydrogen')
      assert.match(params.prompt[0].text, /^Agent instructions:/)
      if (scenario.quota) {
        failure(id, -32603, 'Account quota: fixture-only-secret')
        break
      }
      prompt = id
      send({
        id: 'native-permission',
        method: 'session/request_permission',
        params: { sessionId, options: [{ optionId: 'allow', kind: 'allow_once' }] },
      })
      break
    case 'session/cancel':
      assert.equal(params.sessionId, sessionId)
      cancelled = true
      response(prompt, { stopReason: 'cancelled' })
      break
    case undefined:
      if (id === 'native-permission') {
        assert.deepEqual(message.result, { outcome: { outcome: 'cancelled' } })
        send({
          id: 'native-file',
          method: 'fs/read_text_file',
          params: { sessionId, path: __filename },
        })
      } else {
        assert.equal(id, 'native-file')
        assert.equal(message.error.code, -32601)
        if (scenario.toolCalls) {
          for (const { name, args, expectText, isError = false } of scenario.toolCalls) {
            const result = await mcp.callTool({ name, arguments: args }).catch((error) => {
              if (!cancelled) throw error
            })
            if (cancelled) return
            const text = result.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('\n')
            const actualError = Boolean(result.isError)
            record({ method: 'fixture/tool-result', name, isError: actualError })
            assert.equal(actualError, isError, `Unexpected ${name} status: ${text}`)
            if (expectText) assert(text.includes(expectText), `Unexpected ${name} result: ${text}`)
          }
        }
        if (scenario.reply) {
          update(scenario.reply)
          response(prompt, { stopReason: 'end_turn' })
          break
        }
        update('Gemini replied through ')
        if (!scenario.waitForReply)
          setTimeout(() => {
            update('the subscription account.')
            response(prompt, { stopReason: 'end_turn' })
          }, 700)
      }
      break
    default:
      failure(id, -32601, 'Unexpected fixture request')
  }
})
