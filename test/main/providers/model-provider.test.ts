import { describe, expect, it } from 'vitest'
import { ModelProviderAdapter } from '../../../src/main/providers/model-provider'
import { isModelConnected } from '../../../src/shared/model-connections'

class CatalogProvider extends ModelProviderAdapter {
  constructor(
    private readonly authenticated: boolean,
    private readonly load: () => Promise<unknown>,
  ) {
    super()
  }

  protected async readConnection(signal: AbortSignal) {
    return {
      status: this.authenticated ? ('ready' as const) : ('disconnected' as const),
      authenticated: this.authenticated,
      error: null,
      ...(this.authenticated ? await this.catalog(signal, this.load) : { models: [] }),
    }
  }
}

describe('uniform ModelProviderAdapter contract', () => {
  it('returns validated, SDK-neutral models without leaking extra SDK fields', async () => {
    const provider = new CatalogProvider(true, async () => [
      { id: 'one', name: 'One', sdkCredential: 'not-a-renderer-field' },
    ])
    expect(await provider.listModels(new AbortController().signal)).toEqual([
      { id: 'one', name: 'One' },
    ])
  })

  it.each(['empty', 'duplicate', 'too-large', 'failure'] as const)(
    'reports %s catalogue failures without changing known native authentication',
    async (kind) => {
      const provider = new CatalogProvider(true, async () => {
        if (kind === 'failure')
          throw new Error('Model lookup failed: {"access_token":"fixture-secret"}')
        if (kind === 'empty') return []
        if (kind === 'duplicate')
          return [
            { id: 'same', name: 'One' },
            { id: 'same', name: 'Two' },
          ]
        return Array.from({ length: 1001 }, (_, index) => ({ id: `model-${index}`, name: 'Model' }))
      })
      const connection = await provider.check(new AbortController().signal)
      expect(isModelConnected(connection)).toBe(true)
      expect(connection.models).toEqual([])
      expect(connection.modelsError).toBeTruthy()
      expect(connection.modelsError).not.toContain('fixture-secret')
      await expect(provider.listModels(new AbortController().signal)).rejects.toThrow()
    },
  )

  it('does not discover models for a logged-out account or fabricate native login for an endpoint', async () => {
    let reads = 0
    const provider = new CatalogProvider(false, async () => {
      reads++
      return [{ id: 'one', name: 'One' }]
    })
    await expect(provider.listModels(new AbortController().signal)).rejects.toThrow(
      'Connect this Provider',
    )
    expect(reads).toBe(0)
    await expect(
      provider.login(
        new AbortController().signal,
        () => {},
        async () => {},
      ),
    ).rejects.toThrow('endpoint credentials')
    await expect(provider.logout(new AbortController().signal)).rejects.toThrow(
      'endpoint credentials',
    )
  })
})
