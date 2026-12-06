import { describe, expect, it, vi } from 'vitest'
import {
  providerRedactionSecrets,
  redactToolText,
  ToolTextRedactor,
  withRedactionSecrets,
} from '../../../src/main/tools/redaction'

describe('Streaming tool diagnostic redaction', () => {
  it('isolates invocation secrets across asynchronous work and releases them afterward', async () => {
    const first = 'synthetic-first-profile-key'
    const second = 'synthetic-second-profile-key'
    const output = await Promise.all(
      [first, second].map((key) =>
        withRedactionSecrets([key], async () => {
          await Promise.resolve()
          return redactToolText(`${first} ${second}`)
        }),
      ),
    )
    expect(output).toEqual([`[redacted] ${second}`, `${first} [redacted]`])
    expect(redactToolText(`${first} ${second}`)).toBe(`${first} ${second}`)
  })

  it('does not expose known secrets split across process chunks', () => {
    vi.stubEnv('COHORT_TEST_SECRET', 'fixture-secret-split-across-chunks')
    try {
      for (let split = 1; split < 32; split++) {
        const input = `prefix ${'x'.repeat(300)} fixture-secret-split-across-chunks suffix ${'y'.repeat(300)}`
        const redactor = new ToolTextRedactor()
        let result = ''
        for (let offset = 0; offset < input.length; offset += split)
          result += redactor.append(input.slice(offset, offset + split))
        result += redactor.append('', true)
        expect(result).toBe(input.replace('fixture-secret-split-across-chunks', '[redacted]'))
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('redacts unbounded credential-like tokens without retaining their whole output', () => {
    const redactor = new ToolTextRedactor()
    let result = redactor.append(`header Bearer ${'x'.repeat(500)}`)
    for (let index = 0; index < 20; index++) result += redactor.append('x'.repeat(500))
    result += redactor.append(' end\n')
    result += redactor.append('', true)
    expect(result).toBe('header [redacted] end\n')
  })

  it('preserves Unicode and chunk boundaries for nonsecret data', () => {
    const redactor = new ToolTextRedactor()
    const source = 'Unicode 😀 文本 '.repeat(100)
    let result = ''
    for (let offset = 0; offset < source.length; offset += 7)
      result += redactor.append(source.slice(offset, offset + 7))
    result += redactor.append('', true)
    expect(result).toBe(source)
  })

  it('selects provider credentials without redacting short non-credential tuning values', () => {
    expect(
      providerRedactionSecrets('sk-primary', {
        CLAUDE_CODE_MAX_RETRIES: '3',
        API_TIMEOUT_MS: '30000',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '9999999',
        FEATURE_FLAG: 'true',
        EMPTY_VAR: '',
        SHORT_TOKEN: '123',
        MY_TOKEN: 'abcd',
        CUSTOM_HINT: 'synthetic-extra-value',
        DUPLICATE_KEY: 'sk-primary',
      }),
    ).toEqual(['synthetic-extra-value', 'sk-primary', 'abcd'])

    expect(providerRedactionSecrets('123', { MY_FLAG: '1' })).toEqual([])
  })
})
