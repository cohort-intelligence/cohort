import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { testCredentialCipher } from '../../support/credential-cipher'
import { ProviderStore } from '../../../src/main/providers/store'
import { providerProcessEnvironment } from '../../../src/main/providers/environment'

const provider = {
  type: 'openai',
  baseUrl: 'https://models.example.invalid/v1',
  wireApi: 'responses',
  apiKeyEnv: 'OPENAI_API_KEY',
} as const
const entry = (name: string, value: string | null) => ({ name, value })
const key = 'synthetic-selected-key'
const reference = (id: string) => ({ type: 'profile' as const, id })

describe('saved Provider environments', () => {
  it('uses a supplied Anthropic token for a new connection without an explicit auth mode', async () => {
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const store = new ProviderStore(directory, cipher)
    const anthropic = { type: 'anthropic', baseUrl: 'https://gateway.example.invalid' } as const
    const token = 'synthetic-gateway-token'
    const saved = await store.save({
      name: 'Bearer gateway',
      provider: anthropic,
      environment: [entry('ANTHROPIC_API_KEY', ''), entry('ANTHROPIC_AUTH_TOKEN', token)],
    })
    expect(saved).toMatchObject({
      provider: { ...anthropic, authType: 'bearer' },
      environmentNames: ['ANTHROPIC_AUTH_TOKEN'],
    })
    const reopened = new ProviderStore(directory, cipher)
    expect(await reopened.resolve(reference(saved.id))).toMatchObject({
      provider: { ...anthropic, authType: 'bearer' },
      environment: { ANTHROPIC_AUTH_TOKEN: token },
      apiKey: token,
    })
    expect(await readFile(join(directory, 'provider-environments.json'), 'utf8')).not.toContain(
      token,
    )
  })

  it('does not infer bearer auth across explicit, ambiguous or already saved Anthropic settings', async () => {
    const store = new ProviderStore(await temporaryDirectory(), testCredentialCipher())
    const anthropic = { type: 'anthropic', baseUrl: 'https://gateway.example.invalid' } as const
    const apiKey = entry('ANTHROPIC_API_KEY', key)
    const token = entry('ANTHROPIC_AUTH_TOKEN', 'synthetic-gateway-token')
    const input = { name: 'Gateway', provider: anthropic }
    const saved = await store.save({
      ...input,
      environment: [apiKey, entry('ANTHROPIC_AUTH_TOKEN', '')],
    })
    expect(saved.environmentNames).toEqual(['ANTHROPIC_API_KEY'])
    for (const invalid of [
      { ...input, environment: [apiKey, token] },
      { ...input, provider: { ...anthropic, authType: 'api-key' as const }, environment: [token] },
      { ...input, id: saved.id, environment: [token] },
    ]) {
      await expect(store.save(invalid)).rejects.toThrow('Bearer token')
    }
    expect(await store.list()).toEqual([saved])
    expect(await store.resolve(reference(saved.id))).toMatchObject({
      provider: anthropic,
      apiKey: key,
    })
  })

  it('encrypts all values and applies retain, replace and remove without exposing their contents', async () => {
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const store = new ProviderStore(directory, cipher)
    const saved = await store.save({
      name: 'Work connection',
      provider,
      environment: [entry('OPENAI_API_KEY', key), entry('CUSTOM_HINT', 'synthetic-extra-value')],
    })
    expect(saved).toEqual({
      id: saved.id,
      name: 'Work connection',
      provider,
      environmentNames: ['CUSTOM_HINT', 'OPENAI_API_KEY'],
    })
    const registry = join(directory, 'provider-environments.json')
    for (const file of [registry, join(directory, 'settings.yaml')]) {
      const contents = await readFile(file, 'utf8')
      expect(contents).not.toContain(key)
      expect(contents).not.toContain('synthetic-extra-value')
    }
    const reopened = new ProviderStore(directory, cipher)
    await reopened.save({ id: saved.id, name: 'Renamed', provider, environment: [] })
    expect((await reopened.resolve(reference(saved.id))).environment).toEqual({
      CUSTOM_HINT: 'synthetic-extra-value',
      OPENAI_API_KEY: key,
    })
    await reopened.save({
      id: saved.id,
      name: 'Renamed',
      provider,
      environment: [entry('CUSTOM_HINT', null), entry('OPENAI_API_KEY', 'synthetic-rotated-key')],
    })
    expect(await reopened.resolve(reference(saved.id))).toMatchObject({
      apiKey: 'synthetic-rotated-key',
      environment: { OPENAI_API_KEY: 'synthetic-rotated-key' },
    })
    expect(await reopened.list()).toEqual([
      expect.objectContaining({ environmentNames: ['OPENAI_API_KEY'] }),
    ])
    await reopened.save({
      id: saved.id,
      name: 'Renamed',
      provider,
      environment: [entry('OPENAI_API_KEY', null)],
    })
    await expect(reopened.resolve(reference(saved.id))).rejects.toThrow(
      'Set a valid OPENAI_API_KEY',
    )
    expect(await reopened.resolve({ type: 'codex' })).toEqual({ provider: { type: 'codex' } })
    await reopened.remove(saved.id)
    await expect(reopened.resolve(reference(saved.id))).rejects.toThrow('no longer exists')
  })

  it('starts concurrent child environments with separate same-named credentials, without modifying the parent', async () => {
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const saved = await Promise.all(
      ['One', 'Two'].map((name) =>
        new ProviderStore(directory, cipher).save({
          name,
          provider,
          environment: [
            entry('OPENAI_API_KEY', `synthetic-key-${name}`),
            entry('CUSTOM_HINT', name),
          ],
        }),
      ),
    )
    const store = new ProviderStore(directory, cipher)
    const environment = (
      await Promise.all(saved.map(({ id }) => store.resolve(reference(id))))
    ).map((resolved) => resolved.environment)
    const before = process.env.OPENAI_API_KEY
    const run = promisify(execFile)
    const stdout = await Promise.all(
      [...environment, undefined].map(
        async (values) =>
          (
            await run(
              process.execPath,
              [
                '-e',
                'process.stdout.write(JSON.stringify([process.env.OPENAI_API_KEY, process.env.CUSTOM_HINT]))',
              ],
              {
                env: providerProcessEnvironment(process.env, values),
              },
            )
          ).stdout,
      ),
    )
    expect(stdout.map((text) => JSON.parse(text))).toEqual([
      ['synthetic-key-One', 'One'],
      ['synthetic-key-Two', 'Two'],
      [null, null],
    ])
    expect(process.env.OPENAI_API_KEY).toBe(before)
  })

  it('rejects rebinds, ambiguous keys and reserved routing/launch controls before committing', async () => {
    const store = new ProviderStore(await temporaryDirectory(), testCredentialCipher())
    const original = { name: 'Provider', provider, environment: [entry('OPENAI_API_KEY', key)] }
    const saved = await store.save(original)
    await expect(
      store.save({
        ...original,
        id: saved.id,
        provider: { ...provider, baseUrl: 'https://other.invalid/v1' },
      }),
    ).rejects.toThrow('Create a new Provider')
    await expect(
      store.save({
        ...original,
        environment: [...original.environment, entry('openai_api_key', 'other')],
      }),
    ).rejects.toThrow('Invalid Provider connection')
    for (const variable of [
      'Path',
      'CODEX_HOME',
      'OPENAI_BASE_URL',
      'NODE_OPTIONS',
      'HTTPS_PROXY',
      'PYTHONPATH',
      'PYTHONSTARTUP',
      'PSMODULEPATH',
      'CORECLR_PROFILER_PATH',
      'COR_ENABLE_PROFILING',
      'IFS',
      'SHELLOPTS',
      'MALLOC_INSERT_LIBRARIES',
      'OBJC_DISABLE_INITIALIZE_FORK_SAFETY',
      'CFNETWORK_DIAGNOSTICS',
      'GRPC_DEFAULT_SSL_ROOTS_FILE_PATH',
      'AWS_CA_BUNDLE',
      'GOENV',
      'GODEBUG',
      'NPM_CONFIG_REGISTRY',
      'PIP_INDEX_URL',
    ]) {
      await expect(
        store.save({ ...original, environment: [...original.environment, entry(variable, key)] }),
      ).rejects.toThrow(`Environment variable ${variable} is reserved`)
    }
    await expect(
      store.save({
        ...original,
        provider: { ...provider, baseUrl: 'http://remote.invalid/v1' },
      }),
    ).rejects.toThrow('Use HTTPS')
    expect(await store.list()).toEqual([saved])
    expect((await store.resolve(reference(saved.id))).apiKey).toBe(key)
  })

  it('allows non-reserved custom variables and provider tuning keys', async () => {
    const store = new ProviderStore(await temporaryDirectory(), testCredentialCipher())
    const anthropic = { type: 'anthropic', baseUrl: 'https://gateway.example.invalid' } as const
    const saved = await store.save({
      name: 'Allowed vars',
      provider: anthropic,
      environment: [
        entry('ANTHROPIC_API_KEY', key),
        entry('API_TIMEOUT_MS', '30000'),
        entry('CLAUDE_CODE_MAX_RETRIES', '2'),
        entry('CLAUDE_CODE_AUTO_COMPACT_WINDOW', '512000'),
        entry('CUSTOM_HINT', 'synthetic-hint'),
        entry('OPENROUTER_API_KEY', 'synthetic-openrouter-key'),
      ],
    })
    expect(saved.environmentNames).toEqual([
      'ANTHROPIC_API_KEY',
      'API_TIMEOUT_MS',
      'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
      'CLAUDE_CODE_MAX_RETRIES',
      'CUSTOM_HINT',
      'OPENROUTER_API_KEY',
    ])
    expect((await store.resolve(reference(saved.id))).environment).toMatchObject({
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '512000',
    })
  })

  it('accepts only a bounded token count for the compaction window and keeps model routing reserved', async () => {
    const store = new ProviderStore(await temporaryDirectory(), testCredentialCipher())
    const anthropic = { type: 'anthropic', baseUrl: 'https://gateway.example.invalid' } as const
    const input = { name: 'Tuned', provider: anthropic }
    const credential = entry('ANTHROPIC_API_KEY', key)
    for (const value of ['', '0', '-1', '512k', '1e6', '0512000', '10000000', ' 512000']) {
      const failure = await store
        .save({
          ...input,
          environment: [credential, entry('CLAUDE_CODE_AUTO_COMPACT_WINDOW', value)],
        })
        .catch((error: unknown) => String(error))
      expect(failure, value).toContain(
        'Set CLAUDE_CODE_AUTO_COMPACT_WINDOW to a whole number of tokens below 10,000,000.',
      )
    }
    for (const name of [
      'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'CLAUDE_CODE_SUBAGENT_MODEL',
      'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
      'ANTHROPIC_BASE_URL',
    ]) {
      await expect(
        store.save({ ...input, environment: [credential, entry(name, 'vendor-model')] }),
      ).rejects.toThrow(`Environment variable ${name} is reserved`)
    }
    await expect(
      store.save({
        name: 'Other protocol',
        provider,
        environment: [
          entry('OPENAI_API_KEY', key),
          entry('CLAUDE_CODE_AUTO_COMPACT_WINDOW', '512000'),
        ],
      }),
    ).rejects.toThrow('Environment variable CLAUDE_CODE_AUTO_COMPACT_WINDOW is reserved')
    expect(await store.list()).toEqual([])
  })

  it('binds a model catalogue endpoint to the connection and keeps earlier bindings valid', async () => {
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const store = new ProviderStore(directory, cipher)
    const anthropic = {
      type: 'anthropic',
      baseUrl: 'https://vendor.example.invalid/anthropic',
    } as const
    const catalogUrl = 'https://vendor.example.invalid/v1'
    const environment = [entry('ANTHROPIC_AUTH_TOKEN', key)]
    const plain = await store.save({ name: 'No catalogue', provider: anthropic, environment })
    const listed = await store.save({
      name: 'Catalogue',
      provider: { ...anthropic, catalogUrl },
      environment,
    })
    expect(listed.provider).toEqual({ ...anthropic, catalogUrl, authType: 'bearer' })

    // A connection without the field hashes exactly as it did before the field
    // existed, so secrets saved by earlier builds still decrypt.
    const registry = JSON.parse(
      await readFile(join(directory, 'provider-environments.json'), 'utf8'),
    ) as Record<string, { binding: string }>
    expect(registry[plain.id]!.binding).toBe(
      createHash('sha256')
        .update(JSON.stringify([plain.id, { ...anthropic, authType: 'bearer' }]))
        .digest('hex'),
    )
    expect(registry[listed.id]!.binding).not.toBe(registry[plain.id]!.binding)

    const reopened = new ProviderStore(directory, cipher)
    expect(await reopened.resolve(reference(plain.id))).toMatchObject({
      provider: { ...anthropic, authType: 'bearer' },
      apiKey: key,
    })
    expect(await reopened.resolve(reference(listed.id))).toMatchObject({
      provider: { ...anthropic, catalogUrl, authType: 'bearer' },
      apiKey: key,
    })
    const bearer = { ...anthropic, authType: 'bearer' } as const
    for (const [id, provider] of [
      [plain.id, { ...bearer, catalogUrl }],
      [listed.id, { ...bearer, catalogUrl: 'https://vendor.example.invalid/v2' }],
      [listed.id, bearer],
    ] as const) {
      await expect(
        reopened.save({ id, name: 'Edited', provider, environment: [] }),
      ).rejects.toThrow('Create a new Provider')
    }
    await expect(
      reopened.save({
        name: 'Elsewhere',
        provider: { ...anthropic, catalogUrl: 'https://other.example.invalid/v1' },
        environment,
      }),
    ).rejects.toThrow('Invalid Provider connection')
    expect(await reopened.list()).toEqual([plain, listed])
  })

  it('never sends stored secrets to a mismatched definition or echoes corrupt stored data', async () => {
    const directory = await temporaryDirectory()
    const store = new ProviderStore(directory, testCredentialCipher())
    const saved = await store.save({
      name: 'Provider',
      provider,
      environment: [entry('OPENAI_API_KEY', key)],
    })
    await store.settingsStore.updateGlobal((settings) => ({
      ...settings,
      providers: [
        {
          id: saved.id,
          name: saved.name,
          provider: { ...provider, baseUrl: 'https://edited.invalid/v1' },
        },
      ],
    }))
    await expect(store.resolve(reference(saved.id))).rejects.toThrow('secrets do not match')
    await writeFile(join(directory, 'provider-environments.json'), key)
    const error = await store
      .resolve(reference(saved.id))
      .catch((failure: unknown) => String(failure))
    expect(error).toContain('Unable to read encrypted Provider environments')
    expect(error).not.toContain(key)
  })

  it('encrypts empty-string values in an envelope so macOS-like ciphers round-trip them cleanly', async () => {
    const directory = await temporaryDirectory()
    const base = testCredentialCipher()
    const macOsLikeCipher = {
      ...base,
      encryptString: (value: string) =>
        value.length === 0 ? Buffer.alloc(0) : base.encryptString(value),
    }
    const store = new ProviderStore(directory, macOsLikeCipher)
    const saved = await store.save({
      name: 'Empty hint',
      provider,
      environment: [entry('OPENAI_API_KEY', key), entry('EMPTY_OPTION', '')],
    })
    expect(saved.environmentNames).toEqual(['EMPTY_OPTION', 'OPENAI_API_KEY'])
    const reopened = new ProviderStore(directory, macOsLikeCipher)
    expect(await reopened.resolve(reference(saved.id))).toMatchObject({
      apiKey: key,
      environment: { OPENAI_API_KEY: key, EMPTY_OPTION: '' },
    })
  })

  it('rejects swapped variable blobs, cross-provider blobs and forged plaintext bindings on resolve', async () => {
    const directory = await temporaryDirectory()
    const cipher = testCredentialCipher()
    const store = new ProviderStore(directory, cipher)
    const registry = join(directory, 'provider-environments.json')
    const first = await store.save({
      name: 'First',
      provider,
      environment: [entry('OPENAI_API_KEY', key), entry('CUSTOM_HINT', 'hint-one')],
    })
    const second = await store.save({
      name: 'Second',
      provider,
      environment: [entry('OPENAI_API_KEY', 'synthetic-second-key')],
    })
    const original = JSON.parse(await readFile(registry, 'utf8')) as Record<
      string,
      { binding: string; values: Record<string, string> }
    >

    const swappedVars = structuredClone(original)
    swappedVars[first.id]!.values.OPENAI_API_KEY = original[first.id]!.values.CUSTOM_HINT!
    swappedVars[first.id]!.values.CUSTOM_HINT = original[first.id]!.values.OPENAI_API_KEY!
    await writeFile(registry, JSON.stringify(swappedVars))
    await expect(store.resolve(reference(first.id))).rejects.toThrow('secrets do not match')

    const swappedProviders = structuredClone(original)
    swappedProviders[second.id]!.values.OPENAI_API_KEY = original[first.id]!.values.OPENAI_API_KEY!
    await writeFile(registry, JSON.stringify(swappedProviders))
    await expect(store.resolve(reference(second.id))).rejects.toThrow('secrets do not match')

    const malformed = structuredClone(original)
    malformed[first.id]!.values.OPENAI_API_KEY = 'not!base64!'
    await writeFile(registry, JSON.stringify(malformed))
    await expect(store.resolve(reference(first.id))).rejects.toThrow(
      'Unable to read encrypted Provider environments',
    )

    const tamperedProvider = { ...provider, baseUrl: 'https://forged.invalid/v1' }
    await store.settingsStore.updateGlobal((settings) => ({
      ...settings,
      providers: settings.providers.map((item) =>
        item.id === first.id ? { ...item, provider: tamperedProvider } : item,
      ),
    }))
    const forged = structuredClone(original)
    forged[first.id]!.binding = createHash('sha256')
      .update(JSON.stringify([first.id, tamperedProvider]))
      .digest('hex')
    await writeFile(registry, JSON.stringify(forged))
    await expect(store.resolve(reference(first.id))).rejects.toThrow('secrets do not match')
  })

  it('allows recovering from undecryptable secrets only when all undecryptable entries are replaced or removed', async () => {
    const directory = await temporaryDirectory()
    const registry = join(directory, 'provider-environments.json')
    const initial = new ProviderStore(directory, testCredentialCipher())
    const saved = await initial.save({
      name: 'Recoverable',
      provider,
      environment: [entry('OPENAI_API_KEY', key), entry('CUSTOM_HINT', 'old-hint')],
    })
    const beforeRecovery = await readFile(registry, 'utf8')

    const reopened = new ProviderStore(directory, testCredentialCipher())
    await expect(reopened.resolve(reference(saved.id))).rejects.toThrow('Re-enter its values')

    await expect(
      reopened.save({
        id: saved.id,
        name: 'Partial',
        provider,
        environment: [entry('OPENAI_API_KEY', 'synthetic-new-key')],
      }),
    ).rejects.toThrow('Re-enter its values')
    expect(await readFile(registry, 'utf8')).toBe(beforeRecovery)
    expect((await reopened.list())[0]?.name).toBe('Recoverable')

    await reopened.save({ id: saved.id, name: 'Renamed', provider, environment: [] })
    expect((await reopened.list())[0]?.name).toBe('Renamed')
    expect(await readFile(registry, 'utf8')).toBe(beforeRecovery)

    const recovered = await reopened.save({
      id: saved.id,
      name: 'Recovered',
      provider,
      environment: [entry('OPENAI_API_KEY', 'synthetic-recovered-key'), entry('custom_hint', null)],
    })
    expect(recovered.environmentNames).toEqual(['OPENAI_API_KEY'])
    expect(await reopened.resolve(reference(saved.id))).toMatchObject({
      apiKey: 'synthetic-recovered-key',
      environment: { OPENAI_API_KEY: 'synthetic-recovered-key' },
    })
  })
})
