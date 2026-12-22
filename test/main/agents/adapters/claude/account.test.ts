import { describe, expect, it, vi } from 'vitest'
import {
  ClaudeAccount,
  type ClaudeModelQueryFactory,
} from '../../../../../src/main/agents/adapters/claude/account'
import { claudeEnvironment } from '../../../../../src/main/agents/adapters/claude/provider'
import { temporaryDirectory } from '../../../../support/project'
import { agentRequest } from '../../../../support/agent-runtime'
import type { accountCommand } from '../../../../../src/main/agents/runtime/account-command'
import { join } from 'node:path'

const modelQuery: ClaudeModelQueryFactory = () => ({
  supportedModels: async () => [
    {
      value: 'claude-fixture',
      displayName: 'Claude fixture',
      description: 'Discovered by the fixture SDK',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high'],
    },
  ],
  close: () => {},
  return: async () => ({ value: undefined, done: true }),
})

describe('Claude native account', () => {
  it('logs out of the cohort profile without using an inherited Claude or Keychain profile', async () => {
    let loggedIn = true
    const command = vi.fn<typeof accountCommand>(async (_path, args) => {
      if (args.includes('logout')) {
        loggedIn = false
        return { code: 0, stdout: '' }
      }
      return {
        code: loggedIn ? 0 : 1,
        stdout: JSON.stringify({
          loggedIn,
          authMethod: loggedIn ? 'claude.ai' : 'none',
          apiProvider: 'firstParty',
        }),
      }
    })
    const profile = await temporaryDirectory()
    const account = new ClaudeAccount(
      profile,
      () => ({
        CLAUDE_CONFIG_DIR: 'external-config',
        CLAUDE_SECURESTORAGE_CONFIG_DIR: 'external-keychain',
        ANTHROPIC_API_KEY: 'unselected-key',
      }),
      command,
      () => 'bundled-claude',
      modelQuery,
    )
    await expect(account.logout(new AbortController().signal)).resolves.toMatchObject({
      status: 'disconnected',
      authenticated: false,
    })
    expect(command.mock.calls.map((call) => call[1])).toEqual([
      ['--setting-sources', '', 'auth', 'status', '--json'],
      ['--setting-sources', '', 'auth', 'logout'],
      ['--setting-sources', '', 'auth', 'status', '--json'],
    ])
    for (const call of command.mock.calls) {
      expect(call[2].env.CLAUDE_CONFIG_DIR).toBe(profile)
      expect(call[2].env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(profile)
      expect(call[2].env).not.toHaveProperty('ANTHROPIC_API_KEY')
    }
  })

  it.each(['already-out', 'api-key', 'exit-failure', 'still-authenticated'] as const)(
    'handles %s sign-out without deleting unrelated credentials or faking success',
    async (kind) => {
      const command = vi.fn<typeof accountCommand>(async (_path, args) => {
        if (args.includes('logout')) return { code: kind === 'exit-failure' ? 7 : 0, stdout: '' }
        return {
          code: kind === 'already-out' ? 1 : 0,
          stdout: JSON.stringify({
            loggedIn: kind !== 'already-out',
            authMethod:
              kind === 'api-key' ? 'api_key' : kind === 'already-out' ? 'none' : 'claude.ai',
            apiProvider: 'firstParty',
          }),
        }
      })
      const account = new ClaudeAccount(
        await temporaryDirectory(),
        () => ({}),
        command,
        () => 'bundled-claude',
      )
      const pending = account.logout(new AbortController().signal)
      if (kind === 'already-out')
        await expect(pending).resolves.toMatchObject({ authenticated: false })
      else
        await expect(pending).rejects.toThrow(
          kind === 'api-key'
            ? 'API or gateway'
            : kind === 'exit-failure'
              ? 'exit code 7'
              : 'still signed in',
        )
      expect(command.mock.calls.filter((call) => call[1].includes('logout'))).toHaveLength(
        kind === 'already-out' || kind === 'api-key' ? 0 : 1,
      )
    },
  )

  it('checks the actual bundled CLI with an isolated logged-out account and no model invocation', async () => {
    const directory = await temporaryDirectory()
    const account = new ClaudeAccount(directory, () => ({
      ...process.env,
      CLAUDE_CONFIG_DIR: join(directory, 'account'),
    }))
    await expect(account.check(AbortSignal.timeout(15_000))).resolves.toEqual({
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
    })
  }, 30_000)
  it.each([true, false])(
    'checks the official credential store without inference; logged in: %s',
    async (loggedIn) => {
      const command = vi.fn<typeof accountCommand>(async () => ({
        code: loggedIn ? 0 : 1,
        stdout: JSON.stringify({
          loggedIn,
          authMethod: loggedIn ? 'claude.ai' : 'none',
          apiProvider: 'firstParty',
        }),
      }))
      const profile = await temporaryDirectory()
      const account = new ClaudeAccount(
        profile,
        () => ({
          CLAUDE_CONFIG_DIR: 'external-config',
          ANTHROPIC_BASE_URL: 'https://wrong.invalid',
          ANTHROPIC_API_KEY: 'unselected-key',
        }),
        command,
        () => 'bundled-claude',
        modelQuery,
      )
      expect(await account.check(new AbortController().signal)).toMatchObject({
        status: loggedIn ? 'ready' : 'disconnected',
        authenticated: loggedIn,
        models: loggedIn
          ? [expect.objectContaining({ id: 'claude-fixture', name: 'Claude fixture' })]
          : [],
      })
      expect(command).toHaveBeenCalledWith(
        'bundled-claude',
        ['--setting-sources', '', 'auth', 'status', '--json'],
        expect.objectContaining({
          env: expect.objectContaining({
            ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
            CLAUDE_CONFIG_DIR: profile,
            CLAUDE_SECURESTORAGE_CONFIG_DIR: profile,
          }),
        }),
      )
      expect(command.mock.calls[0]![2].env).not.toHaveProperty('ANTHROPIC_API_KEY')
    },
  )

  it('does not label an API key or gateway account as a native subscription', async () => {
    const command: typeof accountCommand = async () => ({
      code: 0,
      stdout: '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}',
    })
    const account = new ClaudeAccount(
      await temporaryDirectory(),
      () => ({}),
      command,
      () => 'bundled-claude',
    )
    await expect(account.check(new AbortController().signal)).rejects.toThrow('API or gateway')
  })

  it('runs the official subscription sign-in command and checks the resulting account', async () => {
    const command = vi.fn<typeof accountCommand>(async (_path, args, options) => {
      if (args.includes('login')) {
        options.output?.('https://claude.ai/oauth/authorize?state=fixture\n')
        return { code: 0, stdout: '' }
      }
      return {
        code: 0,
        stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}',
      }
    })
    const hint = vi.fn()
    const account = new ClaudeAccount(
      await temporaryDirectory(),
      () => ({}),
      command,
      () => 'bundled-claude',
      modelQuery,
    )
    expect(await account.login(new AbortController().signal, hint)).toMatchObject({
      authenticated: true,
    })
    expect(command.mock.calls[0]![1]).toEqual([
      '--setting-sources',
      '',
      'auth',
      'login',
      '--claudeai',
    ])
    expect(hint).toHaveBeenCalledWith({ url: 'https://claude.ai/oauth/authorize?state=fixture' })
  })

  it('routes an explicitly selected native account to the official service only', () => {
    const agent = { ...agentRequest().agent, provider: { type: 'claude-code' as const } }
    const env = claudeEnvironment(
      agent,
      {
        ANTHROPIC_AUTH_TOKEN: 'unselected-token',
        ANTHROPIC_BASE_URL: 'https://wrong.invalid',
      },
      'cohort-profile',
    )
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    expect(() => claudeEnvironment({ ...agent, apiKey: 'unselected-key' }, {})).toThrow(
      'cannot use',
    )
  })
})
