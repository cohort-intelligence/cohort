import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  applyAppearance,
  clampSurfaceTransparency,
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
  surfaceTransparency: number,
  save: {
    appearance(preference: AppearancePreference): Promise<boolean>
    reduceTransparency(enabled: boolean): Promise<boolean>
    surfaceTransparency(value: number): Promise<boolean>
  },
  report: (message: string) => void,
) {
  const [systemDark, setSystemDark] = useState(initial.systemDark)
  const [saving, setSaving] = useState(false)
  const [draftTransparency, setDraftTransparency] = useState<number | null>(null)
  const pendingTransparency = useRef<number | null>(null)
  const transparencyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savedTransparency = clampSurfaceTransparency(surfaceTransparency)
  const activeTransparency = draftTransparency ?? savedTransparency
  const colorScheme = resolveColorScheme(preference, systemDark)

  useEffect(() => {
    const query = window.matchMedia(SYSTEM_APPEARANCE_QUERY)
    const update = (): void => setSystemDark(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(
    () => () => {
      if (transparencyTimer.current) clearTimeout(transparencyTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (draftTransparency === savedTransparency) setDraftTransparency(null)
  }, [draftTransparency, savedTransparency])

  useLayoutEffect(() => {
    applyAppearance(preference, systemDark, reduceTransparency, activeTransparency)
  }, [preference, systemDark, reduceTransparency, activeTransparency])

  const persist = async (change: () => Promise<boolean>): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    try {
      return await change()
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
    persist(() => save.reduceTransparency(enabled)).then(() => undefined)

  const commitSurfaceTransparency = async (value?: number): Promise<void> => {
    if (transparencyTimer.current) {
      clearTimeout(transparencyTimer.current)
      transparencyTimer.current = null
    }
    const target =
      value !== undefined ? clampSurfaceTransparency(value) : pendingTransparency.current
    pendingTransparency.current = null
    if (target === null || target === savedTransparency) {
      setDraftTransparency(null)
      return
    }
    const ok = await persist(() => save.surfaceTransparency(target))
    if (!ok) setDraftTransparency(null)
  }

  const previewSurfaceTransparency = (value: number): void => {
    const next = clampSurfaceTransparency(value)
    setDraftTransparency(next)
    pendingTransparency.current = next
    if (transparencyTimer.current) clearTimeout(transparencyTimer.current)
    transparencyTimer.current = setTimeout(() => {
      void commitSurfaceTransparency()
    }, 150)
  }

  return {
    preference,
    colorScheme,
    reduceTransparency,
    surfaceTransparency: activeTransparency,
    changePreference,
    changeReduceTransparency,
    previewSurfaceTransparency,
    commitSurfaceTransparency,
    saving,
  }
}
