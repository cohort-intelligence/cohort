import { describe, expect, it, vi } from 'vitest'
import { EndpointModelProvider } from '../../../src/main/providers/endpoint-model-provider'
import { readProviderJson } from '../../../src/main/providers/json-response'
import type { DirectModelProvider } from '../../../src/shared/model-provider'

describe('endpoint model catalogues', () => {
  it.each([
    { type: 'openai', baseUrl: 'https://provider.invalid/v1', wireApi: 'responses' },
    { type: 'anthropic', baseUrl: 'https://provider.invalid', authType: 'api-key' },
    { type: 'anthropic', baseUrl: 'https://provider.invalid/v1', authType: 'bearer' },
  ] satisfies DirectModelProvider[])(
    'uses only selected credentials and the correct $type model endpoint',
    async (provider) => {
      const request = vi.fn<typeof fetch>(async () =>
        Response.json({
          data: [{ id: 'actual-wire-model', display_name: 'Actual model' }],
          has_more: false,
        }),
      )
      const adapter = new EndpointModelProvider(
        { provider, apiKey: 'selected-fixture-key' },
        request,
      )
      expect(await adapter.listModels(new AbortController().signal)).toEqual([
        {
          id: 'actual-wire-model',
          name: 'Actual model',
        },
      ])
      const [input, options] = request.mock.calls[0]!
      expect(String(input)).toBe(
        provider.type === 'anthropic'
          ? 'https://provider.invalid/v1/models?limit=100'
          : 'https://provider.invalid/v1/models',
      )
      expect(options?.redirect).toBe('error')
      const headers = new Headers(options?.headers)
      expect(
        headers.get(
          provider.type === 'anthropic' && provider.authType === 'api-key'
            ? 'x-api-key'
            : 'Authorization',
        ),
      ).toBe(
        provider.type === 'anthropic' && provider.authType === 'api-key'
          ? 'selected-fixture-key'
          : 'Bearer selected-fixture-key',
      )
      if (provider.type === 'anthropic') expect(headers.get('anthropic-version')).toBe('2023-06-01')
    },
  )

  it.each(['api-key', 'bearer'] as const)(
    'reads only the declared catalogue endpoint for an Anthropic connection using %s',
    async (authType) => {
      const request = vi.fn<typeof fetch>(async () =>
        Response.json({ object: 'list', data: [{ id: 'vendor-model', object: 'model' }] }),
      )
      const adapter = new EndpointModelProvider(
        {
          provider: {
            type: 'anthropic',
            baseUrl: 'https://provider.invalid/anthropic',
            catalogUrl: 'https://provider.invalid/compatible/v1/',
            authType,
          },
          apiKey: 'selected-fixture-key',
        },
        request,
      )
      expect(await adapter.listModels(new AbortController().signal)).toEqual([
        { id: 'vendor-model', name: 'vendor-model' },
      ])
      expect(request).toHaveBeenCalledOnce()
      const [input, options] = request.mock.calls[0]!
      expect(String(input)).toBe('https://provider.invalid/compatible/v1/models')
      expect(options?.redirect).toBe('error')
      const headers = new Headers(options?.headers)
      expect(headers.get('Authorization')).toBe('Bearer selected-fixture-key')
      expect(headers.get('x-api-key')).toBeNull()
      expect(headers.get('anthropic-version')).toBeNull()
    },
  )

  it('does not fall back to the Messages path when the declared catalogue endpoint fails', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('missing', { status: 404 }))
    const adapter = new EndpointModelProvider(
      {
        provider: {
          type: 'anthropic',
          baseUrl: 'https://provider.invalid/anthropic',
          catalogUrl: 'https://provider.invalid/v1',
          authType: 'bearer',
        },
        apiKey: 'selected-key',
      },
      request,
    )
    expect(await adapter.check(new AbortController().signal)).toMatchObject({
      status: 'error',
      authenticated: false,
      models: [],
      modelsError: 'The Provider model catalogue returned HTTP 404.',
    })
    expect(request).toHaveBeenCalledOnce()
  })

  it('reports an HTTP 200 error object as a failed catalogue without echoing it', async () => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ code: 1001, msg: 'untrusted vendor text for selected-key', success: false }),
    )
    const adapter = new EndpointModelProvider(
      {
        provider: { type: 'anthropic', baseUrl: 'https://provider.invalid', authType: 'bearer' },
        apiKey: 'selected-key',
      },
      request,
    )
    const connection = await adapter.check(new AbortController().signal)
    expect(connection).toMatchObject({
      status: 'error',
      authenticated: false,
      models: [],
      modelsError: 'The Provider model catalogue returned an error response.',
    })
    expect(JSON.stringify(connection)).not.toContain('untrusted vendor text')
    expect(JSON.stringify(connection)).not.toContain('selected-key')
  })

  it('reads every API catalogue page and rejects repeated or missing pagination cursors', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: 'first' }], has_more: true, last_id: 'first' }),
      )
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'second' }], has_more: false }))
    const adapter = new EndpointModelProvider(
      {
        provider: { type: 'anthropic', baseUrl: 'https://provider.invalid' },
        apiKey: 'fixture',
      },
      request,
    )
    expect(await adapter.listModels(new AbortController().signal)).toEqual([
      { id: 'first', name: 'first' },
      { id: 'second', name: 'second' },
    ])
    expect(String(request.mock.calls[1]![0])).toContain('after_id=first')
    for (const page of [
      { data: [], has_more: true },
      { data: [], has_more: true, last_id: 'repeat' },
    ]) {
      const repeating = vi.fn<typeof fetch>(async () => Response.json(page))
      const provider = new EndpointModelProvider(
        {
          provider: {
            type: 'openai',
            baseUrl: 'https://provider.invalid/v1',
            wireApi: 'responses',
          },
        },
        repeating,
      )
      await expect(provider.listModels(new AbortController().signal)).rejects.toThrow(/cursor/)
      expect(repeating.mock.calls.length).toBeLessThanOrEqual(2)
    }
  })

  it.each(['empty', 'http-error', 'invalid-json', 'redirect'] as const)(
    'does not substitute profile hints or native models for an %s catalogue',
    async (kind) => {
      const request = vi.fn<typeof fetch>(async () => {
        if (kind === 'redirect') throw new TypeError('Redirect rejected')
        if (kind === 'http-error') return new Response('untrusted response body', { status: 401 })
        if (kind === 'invalid-json') return new Response('not JSON')
        return Response.json({ data: [] })
      })
      const adapter = new EndpointModelProvider(
        {
          provider: {
            type: 'openai',
            baseUrl: 'https://provider.invalid/v1',
            wireApi: 'responses',
          },
          apiKey: 'selected-key',
        },
        request,
      )
      const connection = await adapter.check(new AbortController().signal)
      expect(connection).toMatchObject({ status: 'error', authenticated: false, models: [] })
      expect(connection.modelsError).toBeTruthy()
      expect(JSON.stringify(connection)).not.toContain('selected-key')
      expect(JSON.stringify(connection)).not.toContain('untrusted response body')
    },
  )

  it('accepts exactly 2 MiB and rejects a response one byte over the size limit', async () => {
    const content = '{"data":[]}'
    const limit = 2 * 1024 * 1024
    await expect(
      readProviderJson(new Response(content.padEnd(limit, ' ')), 'Provider'),
    ).resolves.toEqual({ data: [] })
    await expect(
      readProviderJson(new Response(content.padEnd(limit + 1, ' ')), 'Provider'),
    ).rejects.toThrow('exceeds 2 MiB')
  })
})
