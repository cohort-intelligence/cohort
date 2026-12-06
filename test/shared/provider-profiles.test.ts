import { describe, expect, it } from 'vitest'
import {
  providerProfileInputSchema,
  providerProfileSchema,
} from '../../src/shared/provider-profiles'
import { modelProviderSchema, sameProvider } from '../../src/shared/model-provider'
import { providerRuntime } from '../../src/shared/provider-runtime'

const provider = {
  type: 'openai',
  wireApi: 'completions',
  baseUrl: 'http://127.0.0.1:11434/v1',
} as const

describe('Provider connection contracts', () => {
  it('separates selectable references and write-only values from custom connection metadata', () => {
    const environment = [{ name: 'MY_KEY', value: 'synthetic-test-secret' }]
    expect(
      providerProfileInputSchema.safeParse({ name: 'Test', provider, environment }).success,
    ).toBe(true)
    expect(
      providerProfileSchema.safeParse({
        id: 'test',
        name: 'Test',
        provider,
        environment,
        environmentNames: ['MY_KEY'],
      }).success,
    ).toBe(false)
    expect(
      providerProfileInputSchema.safeParse({
        name: 'Wrong',
        provider: { type: 'codex' },
        environment,
      }).success,
    ).toBe(false)
    expect(modelProviderSchema.safeParse(provider).success).toBe(false)
    expect(modelProviderSchema.safeParse({ type: 'profile', id: 'test' }).success).toBe(true)
  })

  it('derives an adapter from the connection or wire protocol, not a second selection', () => {
    expect(providerRuntime(provider)).toBe('copilot')
    expect(providerRuntime({ ...provider, wireApi: 'responses' })).toBe('codex')
    expect(providerRuntime({ type: 'anthropic', baseUrl: 'https://api.anthropic.com' })).toBe(
      'claude-code',
    )
    expect(
      providerRuntime({ type: 'gemini-api', baseUrl: 'https://generativelanguage.googleapis.com' }),
    ).toBe('gemini')
  })

  it('accepts a model catalogue endpoint only on the same origin as an Anthropic endpoint', () => {
    const anthropic = { type: 'anthropic', baseUrl: 'https://vendor.invalid/anthropic' } as const
    const parse = (value: Record<string, unknown>) =>
      providerProfileInputSchema.safeParse({ name: 'Vendor', provider: value })
    const accepted = parse({ ...anthropic, catalogUrl: 'https://vendor.invalid/v1' })
    expect(accepted.success).toBe(true)
    expect(accepted.data?.provider).toEqual({
      ...anthropic,
      catalogUrl: 'https://vendor.invalid/v1',
    })
    expect(parse(anthropic).data?.provider).toEqual(anthropic)
    for (const catalogUrl of [
      'https://other.invalid/v1',
      'https://api.vendor.invalid/v1',
      'http://vendor.invalid/v1',
      'https://vendor.invalid:8443/v1',
      'https://vendor.invalid/v1?key=value',
      'https://user:pass@vendor.invalid/v1',
      'not a url',
      '',
    ]) {
      const rejected = parse({ ...anthropic, catalogUrl })
      expect(rejected.success, catalogUrl).toBe(false)
      expect(rejected.error?.issues[0]?.path, catalogUrl).toEqual(['provider', 'catalogUrl'])
    }
    expect(parse({ ...provider, catalogUrl: 'http://127.0.0.1:11434/v1' }).success).toBe(false)
    expect(sameProvider(anthropic, { ...anthropic, catalogUrl: 'https://vendor.invalid/v1' })).toBe(
      false,
    )
    expect(
      sameProvider(
        { ...anthropic, catalogUrl: 'https://vendor.invalid/v1' },
        { ...anthropic, catalogUrl: 'https://vendor.invalid/v1' },
      ),
    ).toBe(true)
  })

  it('limits the Gemini preview to the official API endpoint', () => {
    const input = {
      name: 'Private Gemini key',
      provider: { type: 'gemini-api', baseUrl: 'https://generativelanguage.googleapis.com' },
    }
    expect(providerProfileInputSchema.safeParse(input).success).toBe(true)
    expect(
      providerProfileInputSchema.safeParse({
        ...input,
        provider: { ...input.provider, baseUrl: 'https://custom.invalid' },
      }).success,
    ).toBe(false)
  })
})
