import { describe, expect, it } from 'vitest'
import { windowAppearanceOptions } from '../../src/main/window-appearance'

describe('integrated desktop appearance', () => {
  it.each([false, true])('keeps native Windows controls with dark=%s', (dark) => {
    expect(
      windowAppearanceOptions({
        platform: 'win32',
        dark,
        reducedTransparency: false,
        windowsBuild: 22621,
      }),
    ).toEqual({
      backgroundColor: '#00000000',
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: dark ? '#f4f4f4' : '#171717',
        height: 64,
      },
      backgroundMaterial: 'acrylic',
    })
  })

  it.each([19045, 22000, undefined, Number.NaN])(
    'does not enable unsupported Windows materials on build %s',
    (windowsBuild) => {
      const options = windowAppearanceOptions({
        platform: 'win32',
        dark: false,
        reducedTransparency: false,
        windowsBuild,
      })
      expect(options.backgroundColor).toBe('#ffffff')
      expect(options.titleBarStyle).toBe('hidden')
      expect(options.titleBarOverlay).toBeDefined()
      expect(options).not.toHaveProperty('backgroundMaterial')
    },
  )

  it.each([false, true])(
    'disables native acrylic when transparency is reduced, dark=%s',
    (dark) => {
      const options = windowAppearanceOptions({
        platform: 'win32',
        dark,
        reducedTransparency: true,
        windowsBuild: 26100,
      })
      expect(options.backgroundColor).toBe(dark ? '#0a0a0a' : '#ffffff')
      expect(options.backgroundMaterial).toBe('none')
      expect(options.titleBarOverlay).toBeDefined()
    },
  )

  it('keeps macOS traffic lights and follows window activity without a title strip', () => {
    expect(
      windowAppearanceOptions({
        platform: 'darwin',
        dark: true,
        reducedTransparency: false,
      }),
    ).toEqual({
      backgroundColor: '#00000000',
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 16, y: 26 },
      visualEffectState: 'followWindow',
      vibrancy: 'sidebar',
    })
  })

  it.each([false, true])(
    'uses an opaque macOS fallback when transparency is reduced, dark=%s',
    (dark) => {
      const options = windowAppearanceOptions({
        platform: 'darwin',
        dark,
        reducedTransparency: true,
      })
      expect(options.backgroundColor).toBe(dark ? '#0a0a0a' : '#ffffff')
      expect(options).not.toHaveProperty('vibrancy')
      expect(options.trafficLightPosition).toEqual({ x: 16, y: 26 })
    },
  )

  it('does not remove native window decorations on other platforms', () => {
    expect(
      windowAppearanceOptions({
        platform: 'linux',
        dark: true,
        reducedTransparency: false,
      }),
    ).toEqual({ backgroundColor: '#0a0a0a' })
  })
})
