import {
  APPEARANCE,
  SURFACE_TRANSPARENCY,
  appearanceSchema,
  type AppearancePreference,
  type ColorScheme,
} from '../../shared/settings'

export {
  APPEARANCE,
  SURFACE_TRANSPARENCY,
  type AppearancePreference,
  type ColorScheme,
} from '../../shared/settings'
export const SYSTEM_APPEARANCE_QUERY = '(prefers-color-scheme: dark)'

export interface InitialAppearance {
  preference: AppearancePreference
  systemDark: boolean
  reduceTransparency: boolean
  surfaceTransparency: number
}

export function isAppearancePreference(value: string): value is AppearancePreference {
  return appearanceSchema.safeParse(value).success
}

export function clampSurfaceTransparency(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return SURFACE_TRANSPARENCY.default
  return Math.min(SURFACE_TRANSPARENCY.max, Math.max(SURFACE_TRANSPARENCY.min, Math.round(value)))
}

export function resolveColorScheme(
  preference: AppearancePreference,
  systemDark: boolean,
): ColorScheme {
  return preference === APPEARANCE.system
    ? systemDark
      ? APPEARANCE.dark
      : APPEARANCE.light
    : preference
}

export function applyAppearance(
  preference: AppearancePreference,
  systemDark: boolean,
  reduceTransparency = false,
  surfaceTransparency: number = SURFACE_TRANSPARENCY.default,
): void {
  const colorScheme = resolveColorScheme(preference, systemDark)
  const transparency = clampSurfaceTransparency(surfaceTransparency)
  document.documentElement.dataset.appearance = preference
  document.documentElement.dataset.theme = colorScheme
  document.documentElement.dataset.reduceTransparency = String(reduceTransparency)
  document.documentElement.dataset.surfaceOpaque = String(transparency === 0)
  document.documentElement.style.colorScheme = colorScheme
  document.documentElement.style.setProperty?.('--surface-transparency', `${transparency}%`)
}

export function initializeAppearance(
  preference: AppearancePreference = APPEARANCE.system,
  reduceTransparency = false,
  surfaceTransparency: number = SURFACE_TRANSPARENCY.default,
): InitialAppearance {
  const systemDark = window.matchMedia(SYSTEM_APPEARANCE_QUERY).matches
  const transparency = clampSurfaceTransparency(surfaceTransparency)
  applyAppearance(preference, systemDark, reduceTransparency, transparency)
  return { preference, systemDark, reduceTransparency, surfaceTransparency: transparency }
}
