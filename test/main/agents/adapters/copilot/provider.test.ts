import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createTestRuntime, sdk, setup } from './test-support'
import type { CustomModelProvider } from '../../../../../src/shared/model-provider'
import { agentRequest } from '../../../../support/agent-runtime'

const provider: CustomModelProvider = {
  type: 'openai',
  baseUrl: 'https://models.example.invalid/v1',
  wireApi: 'completions',
  apiKeyEnv: 'FIXTURE_KEY',
}

function requestWithKey(key: string) {
  return agentRequest({
    agent: {
      ...agentRequest().agent,
      model: 'vendor-model',
      provider,
      apiKey: key,
      environment: { FIXTURE_KEY: key },
    },
  })
}

describe('Copilot custom Provider sessions', () => {
  it('uses a fresh process for each invocation and keeps official sign-in separate', async () => {
    const { runtimeDirectory } = await setup()
    const runtime = createTestRuntime(runtimeDirectory)
    try {
      await runtime.connect()
      await runtime.invoke(requestWithKey('synthetic-first-key'))
      await runtime.invoke(requestWithKey('synthetic-rotated-key'))
      await runtime.invoke(agentRequest())
      expect(sdk.clients.map(({ useLoggedInUser }) => useLoggedInUser)).toEqual([
        true,
        false,
        false,
      ])
      expect(sdk.clients.map(({ env }) => env?.COHORT_PROVIDER_API_KEY)).toEqual([
        undefined,
        'synthetic-first-key',
        'synthetic-rotated-key',
      ])
      expect(sdk.clients[1]?.baseDirectory).not.toBe(sdk.clients[2]?.baseDirectory)
      expect(sdk.clients[1]?.env?.HOME).toBe(join(sdk.clients[1]!.baseDirectory!, 'home'))
      expect(sdk.clients[2]?.env?.HOME).toBe(join(sdk.clients[2]!.baseDirectory!, 'home'))
      expect(sdk.configs[0]?.provider).toMatchObject({
        type: 'openai',
        baseUrl: provider.baseUrl,
        wireApi: 'completions',
        apiKeyCommand: expect.any(String),
      })
      expect(sdk.configs[1]?.provider).toEqual(sdk.configs[0]?.provider)
      expect(sdk.configs[2]?.provider).toBeUndefined()
      expect(JSON.stringify(sdk.configs)).not.toContain('synthetic-')
      expect(sdk.stop).toHaveBeenCalledTimes(2)
    } finally {
      await runtime.stop()
    }
  })

  it('does not use ambient or official credentials when a custom connection is incomplete', async () => {
    const { runtimeDirectory } = await setup()
    const runtime = createTestRuntime(runtimeDirectory)
    vi.stubEnv('FIXTURE_KEY', 'unselected-ambient-key')
    try {
      const request = requestWithKey('synthetic-key')
      request.agent.apiKey = undefined
      request.agent.environment = undefined
      await expect(runtime.invoke(request)).rejects.toThrow('FIXTURE_KEY')
      expect(sdk.clients).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      await runtime.stop()
    }
  })

  it('cancels custom startup and cleans up without creating a session', async () => {
    const { runtimeDirectory } = await setup()
    const runtime = createTestRuntime(runtimeDirectory)
    let finishStartup!: () => void
    sdk.start = () =>
      new Promise<void>((resolve) => {
        finishStartup = resolve
      })
    const controller = new AbortController()
    try {
      const pending = runtime.invoke(requestWithKey('synthetic-key'), { signal: controller.signal })
      const interrupted = expect(pending).rejects.toThrow('Stopped')
      await vi.waitFor(() => expect(finishStartup).toBeTypeOf('function'))
      controller.abort()
      await interrupted
      expect(sdk.stop).toHaveBeenCalledOnce()
      expect(sdk.configs).toEqual([])
    } finally {
      finishStartup?.()
      await runtime.stop()
    }
  })
})
