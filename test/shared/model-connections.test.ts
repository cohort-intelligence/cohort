import { describe, expect, it } from 'vitest'
import {
  initialModelConnections,
  modelConnectionsFor,
  providerModelConnection,
  type ModelConnection,
} from '../../src/shared/model-connections'
import type { ProviderProfile } from '../../src/shared/provider-profiles'

describe('Provider model catalogue lookup', () => {
  it('uses the exact profile ID, never borrowing models from another connection of the same type', () => {
    const accounts = initialModelConnections()
    const providers: ProviderProfile[] = ['red', 'blue'].map((id) => ({
      id,
      name: id,
      environmentNames: ['ANTHROPIC_API_KEY'],
      provider: { type: 'anthropic', baseUrl: 'https://example.invalid' },
    }))
    const connections: ModelConnection[] = [
      ...accounts,
      {
        ...accounts[0]!,
        id: 'profile:blue',
        profileId: 'blue',
        provider: 'anthropic',
        status: 'ready',
        authenticated: true,
        models: [{ id: 'blue-model', name: 'Blue model' }],
      },
    ]
    expect(
      providerModelConnection({ type: 'profile', id: 'red' }, providers, connections),
    ).toBeUndefined()
    expect(
      providerModelConnection({ type: 'profile', id: 'blue' }, providers, connections)?.models[0]
        ?.id,
    ).toBe('blue-model')
    expect(
      providerModelConnection({ type: 'claude-code' }, providers, connections)?.models,
    ).toEqual([])
    expect(modelConnectionsFor(accounts[0]!, connections)).toEqual(connections)
  })
})
