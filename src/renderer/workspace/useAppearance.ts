import { useEffect, useLayoutEffect, useState } from 'react'
import {
  applyAppearance,
  isAppearancePreference,
  resolveColorScheme,
  SYSTEM_APPEARANCE_QUERY,
  type InitialAppearance,
  type AppearancePreference,
} from './appearance'

export function useAppearance(
  initial: InitialAppearance,
  preference: AppearancePreference,
  reduceTransparency: boolean,
  save: {
    appearance(preference: AppearancePreference): Promise<boolean>
    reduceTransparency(enabled: boolean): Promise<boolean>
  },
  report: (message: string) => void,
) {
  const [systemDark, setSystemDark] = useState(initial.systemDark)
  const [saving, setSaving] = useState(false)
  const colorScheme = resolveColorScheme(preference, systemDark)

  useEffect(() => {
    const query = window.matchMedia(SYSTEM_APPEARANCE_QUERY)
    const update = (): void => setSystemDark(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    applyAppearance(preference, systemDark, reduceTransparency)
  }, [preference, systemDark, reduceTransparency])

  const persist = async (change: () => Promise<boolean>): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      await change()
    } finally {
      setSaving(false)
    }
  }

  const changePreference = async (value: string): Promise<void> => {
    if (!isAppearancePreference(value)) {
      report('Choose System, Light or Dark for appearance.')
      return
    }
    await persist(() => save.appearance(value))
  }
  const changeReduceTransparency = (enabled: boolean): Promise<void> =>
    persist(() => save.reduceTransparency(enabled))

  return {
    preference,
    colorScheme,
    reduceTransparency,
    changePreference,
    changeReduceTransparency,
    saving,
  }
}
