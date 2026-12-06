import { describe, expect, it } from 'vitest'
import { pluginError } from '../../../src/renderer/plugins/plugin-errors'

describe('Plugin error feedback', () => {
  it('redacts every credential in an import without hiding the failure', () => {
    expect(
      pluginError(new Error('Connection failed with first-token and second-token'), [
        { AUTH: 'first-token', EMPTY: '' },
        { TOKEN: 'second-token' },
      ]),
    ).toBe('Connection failed with [redacted] and [redacted]')
  })

  it('preserves unknown failures and visible error details without credentials', () => {
    expect(pluginError('Unavailable', [])).toBe('Unavailable')
  })
})
