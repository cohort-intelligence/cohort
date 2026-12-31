import { describe, expect, it, vi } from 'vitest'
import {
  ClaudeAccount,
  bundledClaudeExecutable,
  type ClaudeModelQueryFactory,
} from '../../../../../src/main/agents/adapters/claude/account'
import { claudeModels } from '../../../../../src/main/agents/adapters/claude/models'
import { catalogModel } from '../../../../../src/shared/model-connections'
import { InterruptedRun } from '../../../../../src/main/agents/runtime/errors'
import { temporaryDirectory } from '../../../../support/project'
import type { accountCommand } from '../../../../../src/main/agents/runtime/account-command'
import { join } from 'node:path'
import type { ModelInfo, Query } from '@anthropic-ai/claude-agent-sdk'

const model: ModelInfo = {
  value: 'claude-alias',
  resolvedModel: 'claude-wire-model',
  displayName: 'Claude discovered model',
  description: 'Fixture capability metadata',
  supportsEffort: true,
  supportedEffortLevels: ['low', 'high'],
}
const command: typeof accountCommand = async () => ({
  code: 0,
  stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}',
})

describe('Claude model catalogue', () => {
  it('groups only advertised 1M pairs and retains standalone models', () => {
    const models = claudeModels([
      { value: 'sonnet[1m]', displayName: 'Sonnet 1M', resolvedModel: 'sonnet-wire[1m]' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'sonnet-wire' },
      { value: 'opus[1m]', displayName: 'Opus' },
    ])
    expect(models.map((row) => row.id)).toEqual(['sonnet', 'opus[1m]'])
    expect(models[0]).toMatchObject({
      aliases: ['sonnet-wire'],
      contextWindows: { defaultTokens: 200000, longTokens: 1000000 },
    })
    expect(catalogModel(models, 'sonnet[1m]')).toBe(models[0])
    expect(catalogModel(models, 'sonnet-wire[1m]')).toBe(models[0])
    expect(models[1]?.contextWindows).toBeUndefined()
  })

  it('normalizes SDK aliases and capabilities without inventing a default or copying Copilot models', () => {
    expect(claudeModels([model])).toEqual([
      {
        id: 'claude-alias',
        aliases: ['claude-wire-model'],
        name: 'Claude discovered model',
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['low', 'high'],
      },
    ])
  })

  it('uses supportedModels with an empty user stream, native credentials and no tools or persisted session', async () => {
    const stream = {
      supportedModels: vi.fn(async () => [model]),
      close: vi.fn(),
      return: vi.fn<Query['return']>(async () => ({ value: undefined, done: true })),
    }
    const factory = vi.fn<ClaudeModelQueryFactory>(() => stream)
    const profile = await temporaryDirectory()
    const account = new ClaudeAccount(
      profile,
      () => ({
        CLAUDE_CONFIG_DIR: 'selected-native-home',
        ANTHROPIC_API_KEY: 'unselected-api-key',
        ANTHROPIC_AUTH_TOKEN: 'unselected-oauth-token',
      }),
      command,
      () => 'bundled-fixture',
      factory,
    )
    expect(await account.listModels(new AbortController().signal)).toEqual(claudeModels([model]))
    expect(stream.supportedModels).toHaveBeenCalledOnce()
    expect(stream.close).toHaveBeenCalledOnce()
    expect(stream.return).toHaveBeenCalledExactlyOnceWith(undefined)
    const parameters = factory.mock.calls[0]![0]
    expect(parameters.options).toMatchObject({
      pathToClaudeCodeExecutable: 'bundled-fixture',
      tools: [],
      allowedTools: [],
      skills: [],
      plugins: [],
      mcpServers: {},
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      env: {
        CLAUDE_CONFIG_DIR: profile,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: profile,
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      },
    })
    expect(parameters.options?.env).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(parameters.options?.env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    if (typeof parameters.prompt === 'string') throw new Error('Unexpected user turn')
    expect(await parameters.prompt[Symbol.asyncIterator]().next()).toEqual({
      value: undefined,
      done: true,
    })
  })

  it('keeps login available and reports a failed model list explicitly', async () => {
    const stream = {
      supportedModels: vi.fn(async () => {
        throw new Error('Model list failed: {"access_token":"fixture-token"}')
      }),
      close: vi.fn(),
      return: vi.fn<Query['return']>(async () => ({ value: undefined, done: true })),
    }
    const account = new ClaudeAccount(
      await temporaryDirectory(),
      () => ({}),
      command,
      () => 'bundled-fixture',
      () => stream,
    )
    const status = await account.check(new AbortController().signal)
    expect(status).toMatchObject({ status: 'ready', authenticated: true, models: [] })
    expect(status.modelsError).toContain('Model list failed')
    expect(status.modelsError).not.toContain('fixture-token')
    expect(stream.close).toHaveBeenCalledOnce()
  })

  it('cancels and drains a pending model-list initialization', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<(typeof model)[]>((_resolve, fail) => {
      reject = fail
    })
    const stream = {
      supportedModels: vi.fn(() => pending),
      close: vi.fn(() => reject(new InterruptedRun())),
      return: vi.fn<Query['return']>(async () => ({ value: undefined, done: true })),
    }
    const account = new ClaudeAccount(
      await temporaryDirectory(),
      () => ({}),
      command,
      () => 'bundled-fixture',
      () => stream,
    )
    const controller = new AbortController()
    const listing = account.listModels(controller.signal)
    const rejected = expect(listing).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(stream.supportedModels).toHaveBeenCalledOnce())
    controller.abort()
    await rejected
    expect(stream.close).toHaveBeenCalledOnce()
  })

  it('can initialize the actual bundled SDK model catalogue without emitting a model turn', async () => {
    const directory = await temporaryDirectory()
    const account = new ClaudeAccount(
      directory,
      () => ({
        ...process.env,
        CLAUDE_CONFIG_DIR: join(directory, 'isolated-native-home'),
      }),
      command,
      bundledClaudeExecutable,
    )
    const models = await account.listModels(AbortSignal.timeout(15_000))
    expect(models.length).toBeGreaterThan(0)
    expect(models.every((entry) => entry.id.length > 0 && entry.name.length > 0)).toBe(true)
  }, 30_000)
})
