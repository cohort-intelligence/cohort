import type { TitleBarOverlayOptions } from 'electron'

interface WindowAppearance {
  backgroundColor: string
  titleBarStyle?: 'hidden'
  titleBarOverlay?: TitleBarOverlayOptions
  backgroundMaterial?: 'none' | 'acrylic'
  vibrancy?: 'sidebar'
  visualEffectState?: 'followWindow'
  trafficLightPosition?: { x: number; y: number }
}

export function windowAppearanceOptions({
  platform,
  dark,
  reducedTransparency,
  windowsBuild = 0,
}: {
  platform: NodeJS.Platform
  dark: boolean
  reducedTransparency: boolean
  windowsBuild?: number
}): WindowAppearance {
  const backgroundColor = dark ? '#0a0a0a' : '#ffffff'
  if (platform === 'win32') {
    const acrylicSupported = windowsBuild >= 22621
    return {
      backgroundColor: acrylicSupported && !reducedTransparency ? '#00000000' : backgroundColor,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: dark ? '#f4f4f4' : '#171717',
        height: 64,
      },
      ...(acrylicSupported ? { backgroundMaterial: reducedTransparency ? 'none' : 'acrylic' } : {}),
    }
  }
  if (platform === 'darwin')
    return {
      backgroundColor: reducedTransparency ? backgroundColor : '#00000000',
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 16, y: 26 },
      visualEffectState: 'followWindow',
      ...(!reducedTransparency ? { vibrancy: 'sidebar' } : {}),
    }
  return { backgroundColor }
}
