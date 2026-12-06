import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { query, type Query, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { agentRequest } from '../../../../support/agent-runtime'
import { claudeEnvironment } from '../../../../../src/main/agents/adapters/claude/provider'

describe('Claude Code standalone native runtime', () => {
  it('selects and executes the bundled native CLI without Node on PATH', async () => {
    const env = claudeEnvironment(agentRequest().agent, process.env)
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'path') delete env[name]
    env.PATH = ''
    const launches: SpawnOptions[] = []
    const intercepted = new Error('Offline native-spawn interception; no query was executed.')
    let stream: Query | undefined
    try {
      stream = query({
        prompt: 'Offline spawn verification; this text is never sent to a process.',
        options: {
          env,
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          spawnClaudeCodeProcess: (options) => {
            launches.push(options)
            throw intercepted
          },
        },
      })
      await stream.next()
      throw new Error('The SDK unexpectedly bypassed offline spawn interception.')
    } catch (error) {
      expect(error).toBe(intercepted)
    } finally {
      stream?.close()
    }
    expect(launches).toHaveLength(1)
    const launch = launches[0]!
    expect(launch.command).toContain('@anthropic-ai')
    expect(launch.command).toMatch(/claude(?:\.exe)?$/)
    expect(launch.command).not.toBe(process.execPath)
    expect(launch.command).not.toBe('node')
    expect(existsSync(launch.command)).toBe(true)
    expect(launch.env.PATH).toBe('')
    // --version is an offline native-binary smoke check, not a model request.
    expect(
      execFileSync(launch.command, ['--version'], {
        env,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      }),
    ).toContain('Claude Code')
  })
})
