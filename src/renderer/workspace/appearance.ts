import {
  APPEARANCE,
  appearanceSchema,
  type AppearancePreference,
  type ColorScheme,
} from '../../shared/settings'

export { APPEARANCE, type AppearancePreference, type ColorScheme } from '../../shared/settings'
export const SYSTEM_APPEARANCE_QUERY = '(prefers-color-scheme: dark)'

export interface InitialAppearance {
  preference: AppearancePreference
  systemDark: boolean
  reduceTransparency: boolean
}

export function isAppearancePreference(value: string): value is AppearancePreference {
  return appearanceSchema.safeParse(value).success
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
): void {
  const colorScheme = resolveColorScheme(preference, systemDark)
  document.documentElement.dataset.appearance = preference
  document.documentElement.dataset.theme = colorScheme
  document.documentElement.dataset.reduceTransparency = String(reduceTransparency)
  document.documentElement.style.colorScheme = colorScheme
}

export function initializeAppearance(
  preference: AppearancePreference = APPEARANCE.system,
  reduceTransparency = false,
): InitialAppearance {
  const systemDark = window.matchMedia(SYSTEM_APPEARANCE_QUERY).matches
  applyAppearance(preference, systemDark, reduceTransparency)
  return { preference, systemDark, reduceTransparency }
}
