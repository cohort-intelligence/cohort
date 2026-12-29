import { describe, expect, it } from 'vitest'
import {
  customHarnesses,
  environmentVariablesForPreset,
  harnessEnvironmentShorthands,
  harnessForProvider,
  isCustomHarnessId,
  isProviderPresetId,
  presetsForHarness,
  providerPresetFor,
  providerPresets,
} from '../../../src/renderer/providers/provider-presets'
import {
  inferProviderAuthentication,
  validateProviderEnvironment,
} from '../../../src/main/providers/environment'
import {
  customModelProviderSchema,
  providerCredentialName,
  NATIVE_MODEL_PROVIDER,
} from '../../../src/shared/model-provider'
import { providerLabel, providerRuntime } from '../../../src/shared/provider-runtime'

const compatible = ['zhipu', 'deepseek', 'minimax', 'kimi', 'bailian'] as const

describe('Provider connection presets', () => {
  it('keeps the custom connection Harness list aligned 1:1 with the official Harnesses', () => {
    expect(Object.keys(customHarnesses).sort()).toEqual(Object.values(NATIVE_MODEL_PROVIDER).sort())
    expect(providerLabel({ type: NATIVE_MODEL_PROVIDER.codex })).toBe('Codex')
    for (const [id, { label, defaultPreset }] of Object.entries(customHarnesses)) {
      expect(label.trim(), id).not.toBe('')
      expect(isCustomHarnessId(id)).toBe(true)
      expect(label, id).toBe(providerLabel({ type: id as keyof typeof customHarnesses }))
      expect(providerPresets[defaultPreset].harness).toBe(id)
      expect(presetsForHarness(id as keyof typeof customHarnesses).length).toBeGreaterThanOrEqual(1)
    }
    expect(isCustomHarnessId('toString')).toBe(false)
    expect(isCustomHarnessId('zhipu')).toBe(false)
  })

  it('starts every quick-fill preset from a valid definition routed to its declared Harness', () => {
    for (const [id, entry] of Object.entries(providerPresets)) {
      expect(entry.label.trim(), id).not.toBe('')
      expect(customModelProviderSchema.parse(entry.provider), id).toEqual(entry.provider)
      expect(harnessForProvider(entry.provider), id).toBe(entry.harness)
      expect(providerRuntime(entry.provider), id).toBe(entry.harness)
      expect(isProviderPresetId(id)).toBe(true)
      const vars = environmentVariablesForPreset(entry)
      for (const item of vars) expect(item.name.trim(), id).not.toBe('')
    }
    expect(new Set(Object.values(providerPresets).map(({ label }) => label)).size).toBe(
      Object.keys(providerPresets).length,
    )
    expect(isProviderPresetId('toString')).toBe(false)
  })

  it.each(compatible)(
    'keeps %s on the Claude Code harness with bearer auth, a logo and a same-origin catalogue',
    (id) => {
      const { harness, preview, logo, provider } = providerPresets[id]
      expect(harness).toBe('claude-code')
      expect(preview).toBe(true)
      expect(logo).toBe(id)
      if (provider.type !== 'anthropic') throw new Error('Expected an Anthropic-compatible preset.')
      expect(providerRuntime(provider)).toBe('claude-code')
      const environment = environmentVariablesForPreset(providerPresets[id])
      expect(environment).toEqual([{ name: 'ANTHROPIC_AUTH_TOKEN', value: '' }])
      const tokenDraft = inferProviderAuthentication({
        name: id,
        provider,
        environment: environment.map(({ name }) => ({ name, value: 'synthetic-token' })),
      })
      expect(tokenDraft.provider).toMatchObject({ authType: 'bearer' })
      const keyDraft = inferProviderAuthentication({
        name: id,
        provider,
        environment: [{ name: 'ANTHROPIC_API_KEY', value: 'synthetic-key' }],
      })
      expect(providerCredentialName(keyDraft.provider)).toBe('ANTHROPIC_API_KEY')
      expect(provider.apiKeyEnv).toBeUndefined()
      const endpoint = new URL(provider.baseUrl)
      const catalogue = new URL(provider.catalogUrl!)
      expect(endpoint.protocol).toBe('https:')
      expect(catalogue.origin).toBe(endpoint.origin)
      expect(catalogue.href).not.toBe(endpoint.href)
      if (process.platform === 'win32' || process.platform === 'darwin')
        expect(
          validateProviderEnvironment(tokenDraft.provider, {
            ANTHROPIC_AUTH_TOKEN: 'synthetic-token',
          }),
        ).toBe('synthetic-token')
    },
  )

  it('keeps harness environment variable shorthands valid with their default values', () => {
    const claudeShorthands = harnessEnvironmentShorthands['claude-code']
    expect(claudeShorthands.map(({ name }) => name)).toEqual([
      'API_TIMEOUT_MS',
      'CLAUDE_CODE_MAX_RETRIES',
      'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
    ])
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const env = Object.fromEntries([
        ['ANTHROPIC_API_KEY', 'synthetic-token'],
        ...claudeShorthands.map(({ name, value }) => [name, value]),
      ])
      expect(validateProviderEnvironment(providerPresets.kimi.provider, env)).toBe(
        'synthetic-token',
      )
    }
  })

  it('provides an Ollama Responses quick-fill preset under Codex without requiring an API key', () => {
    expect(presetsForHarness('codex').map(({ id }) => id)).toEqual(['codex', 'codexOllama'])
    expect(providerPresets.codexOllama).toEqual({
      harness: 'codex',
      label: 'Ollama',
      logo: 'ollama',
      provider: {
        type: 'openai',
        wireApi: 'responses',
        baseUrl: 'http://127.0.0.1:11434/v1',
      },
    })
    expect(environmentVariablesForPreset(providerPresets.codexOllama)).toEqual([])
    if (process.platform === 'win32' || process.platform === 'darwin')
      expect(validateProviderEnvironment(providerPresets.codexOllama.provider, {})).toBeUndefined()
  })

  it('labels a connection from its definition and falls back to its protocol', () => {
    for (const [id, { provider }] of Object.entries(providerPresets))
      expect(providerPresetFor(provider), id).toBe(id)
    expect(
      providerPresetFor({
        type: 'openai',
        wireApi: 'responses',
        baseUrl: 'http://127.0.0.1:11434/v1/',
      }),
    ).toBe('codexOllama')
    expect(
      providerPresetFor({
        type: 'openai',
        wireApi: 'responses',
        baseUrl: 'https://gateway.example.invalid/v1',
      }),
    ).toBe('codex')
    expect(
      providerPresetFor({ type: 'anthropic', baseUrl: 'https://API.DeepSeek.com/anthropic/' }),
    ).toBe('deepseek')
    expect(
      providerPresetFor({
        type: 'anthropic',
        baseUrl: 'https://gateway.example.invalid/anthropic',
        catalogUrl: 'https://gateway.example.invalid/v1',
        authType: 'bearer',
      }),
    ).toBe('claude')
    expect(
      providerPresetFor({
        type: 'openai',
        wireApi: 'completions',
        baseUrl: 'https://api.deepseek.com',
      }),
    ).toBe('openai')
  })
})
