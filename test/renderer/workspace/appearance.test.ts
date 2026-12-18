import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APPEARANCE,
  SYSTEM_APPEARANCE_QUERY,
  applyAppearance,
  initializeAppearance,
  isAppearancePreference,
  resolveColorScheme,
} from '../../../src/renderer/workspace/appearance'

afterEach(() => vi.unstubAllGlobals())

describe('appearance preference', () => {
  it.each(Object.values(APPEARANCE))('accepts %s from the shared settings model', (preference) => {
    expect(isAppearancePreference(preference)).toBe(true)
  })

  it.each(['', 'auto', 'Dark', '"light"', 'null', '__proto__'])(
    'rejects invalid preference %j',
    (value) => {
      expect(isAppearancePreference(value)).toBe(false)
    },
  )

  it.each([
    { preference: APPEARANCE.system, systemDark: false, expected: APPEARANCE.light },
    { preference: APPEARANCE.system, systemDark: true, expected: APPEARANCE.dark },
    { preference: APPEARANCE.light, systemDark: false, expected: APPEARANCE.light },
    { preference: APPEARANCE.light, systemDark: true, expected: APPEARANCE.light },
    { preference: APPEARANCE.dark, systemDark: false, expected: APPEARANCE.dark },
    { preference: APPEARANCE.dark, systemDark: true, expected: APPEARANCE.dark },
  ])('resolves $preference with systemDark=$systemDark to $expected', (selection) => {
    expect(resolveColorScheme(selection.preference, selection.systemDark)).toBe(selection.expected)
  })

  it('applies saved appearance and native control color-scheme before React starts', () => {
    const documentElement = { dataset: {}, style: { colorScheme: '' } }
    const matchMedia = vi.fn(() => ({ matches: false }))
    vi.stubGlobal('document', { documentElement })
    vi.stubGlobal('window', { matchMedia })
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('Appearance must not use browser storage')
      },
    })
    expect(initializeAppearance(APPEARANCE.dark)).toEqual({
      preference: APPEARANCE.dark,
      systemDark: false,
      reduceTransparency: false,
      surfaceTransparency: 25,
    })
    expect(matchMedia).toHaveBeenCalledWith(SYSTEM_APPEARANCE_QUERY)
    expect(documentElement).toEqual({
      dataset: {
        appearance: APPEARANCE.dark,
        theme: APPEARANCE.dark,
        reduceTransparency: 'false',
        surfaceOpaque: 'false',
      },
      style: { colorScheme: APPEARANCE.dark },
    })
    applyAppearance(APPEARANCE.system, false)
    expect(documentElement).toEqual({
      dataset: {
        appearance: APPEARANCE.system,
        theme: APPEARANCE.light,
        reduceTransparency: 'false',
        surfaceOpaque: 'false',
      },
      style: { colorScheme: APPEARANCE.light },
    })
    applyAppearance(APPEARANCE.system, true)
    expect(documentElement.style.colorScheme).toBe(APPEARANCE.dark)
  })

  it('defaults to system when no saved application preference exists', () => {
    vi.stubGlobal('document', { documentElement: { dataset: {}, style: {} } })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    expect(initializeAppearance()).toEqual({
      preference: APPEARANCE.system,
      systemDark: true,
      reduceTransparency: false,
      surfaceTransparency: 25,
    })
  })

  it('restores reduced transparency and surface transparency before React and preserves them when the theme changes', () => {
    const props = new Map<string, string>()
    const documentElement = {
      dataset: {},
      style: {
        colorScheme: '',
        setProperty: (name: string, value: string) => props.set(name, value),
      },
    }
    vi.stubGlobal('document', { documentElement })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    expect(initializeAppearance(APPEARANCE.light, true, 45)).toEqual({
      preference: APPEARANCE.light,
      systemDark: false,
      reduceTransparency: true,
      surfaceTransparency: 45,
    })
    expect(documentElement.dataset).toMatchObject({
      reduceTransparency: 'true',
      surfaceOpaque: 'false',
    })
    expect(props.get('--surface-transparency')).toBe('45%')
    applyAppearance(APPEARANCE.dark, false, true, 0)
    expect(documentElement.dataset).toMatchObject({
      theme: APPEARANCE.dark,
      reduceTransparency: 'true',
      surfaceOpaque: 'true',
    })
    expect(props.get('--surface-transparency')).toBe('0%')
    applyAppearance(APPEARANCE.dark, false, false, 99)
    expect(documentElement.dataset).toMatchObject({
      reduceTransparency: 'false',
      surfaceOpaque: 'false',
    })
    expect(props.get('--surface-transparency')).toBe('70%')
  })
})

function luminance(color: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((total, weight, index) => {
    const channel = Number.parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    return total + weight * linear
  }, 0)
}

describe('appearance palettes', () => {
  const content = readFileSync(new URL('../../../src/renderer/tokens.css', import.meta.url), 'utf8')
  const palettes = new Map<string, Map<string, string>>()
  for (const [, scheme = APPEARANCE.dark, body] of content.matchAll(
    /^:root(?:\[data-theme='(light)'\])?\s*\{([^}]+)\}/gm,
  )) {
    if (!body) throw new Error('Appearance palette is empty.')
    const colors = new Map<string, string>()
    for (const [, name, color] of body.matchAll(/(--[\w-]+):\s*(#[\da-f]{6});/gi)) {
      if (!name || !color) throw new Error('Appearance color declaration is invalid.')
      colors.set(name, color)
    }
    palettes.set(scheme, colors)
  }

  it('defines both complete light and dark color palettes', () => {
    expect([...palettes.keys()]).toEqual([APPEARANCE.dark, APPEARANCE.light])
    expect([...palettes.get(APPEARANCE.light)!.keys()]).toEqual([
      ...palettes.get(APPEARANCE.dark)!.keys(),
    ])
  })

  it.each([APPEARANCE.light, APPEARANCE.dark])(
    '%s keeps body, supporting, action and semantic text at least 4.5:1',
    (scheme) => {
      const colors = palettes.get(scheme)!
      const pairs = [
        ['--text', '--bg'],
        ['--text', '--raised'],
        ['--muted', '--bg'],
        ['--muted', '--raised'],
        ['--muted', '--sidebar'],
        ['--muted', '--approval-bg'],
        ['--accent', '--bg'],
        ['--accent', '--raised'],
        ['--on-accent', '--accent'],
        ['--on-accent', '--accent-hover'],
        ['--user-text', '--bg'],
        ['--error-text', '--error-bg'],
        ['--error-text', '--error-banner-bg'],
        ['--error-badge-text', '--bg'],
        ['--warning-text', '--warning-bg'],
        ['--warning-badge-text', '--bg'],
        ['--diff-added-text', '--diff-added-bg'],
        ['--diff-removed-text', '--diff-removed-bg'],
        ['--line-number', '--sidebar'],
        ['--line-number', '--diff-added-bg'],
        ['--line-number', '--diff-removed-bg'],
      ]
      for (const [foreground, background] of pairs) {
        const text = colors.get(foreground!)!
        const surface = colors.get(background!)!
        expect(text).toMatch(/^#[\da-f]{6}$/i)
        expect(surface).toMatch(/^#[\da-f]{6}$/i)
        const first = luminance(text)
        const second = luminance(surface)
        const ratio = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
        expect(ratio, `${scheme}: ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5)
      }
    },
  )
})
