import { useEffect, useState } from 'react'
import { clampPaneWidth, PANE_LIMITS } from './pane-layout'

export function usePaneLayout() {
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [navigation, setNavigation] = useState<number>(PANE_LIMITS.navigation.initial)
  const [evidence, setEvidence] = useState<number>(PANE_LIMITS.evidence.initial)
  useEffect(() => {
    const resize = (): void => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const navigationWidth = sidebarCollapsed ? PANE_LIMITS.collapsed : navigation
  const maximum = (limit: number): number =>
    Math.min(limit, viewportWidth - navigationWidth - PANE_LIMITS.conversation)
  return {
    viewportWidth,
    sidebarCollapsed,
    toggleSidebar: () => setSidebarCollapsed((current) => !current),
    navigationWidth,
    setNavigation,
    evidenceWidth: clampPaneWidth(
      evidence,
      PANE_LIMITS.evidence.minimum,
      maximum(PANE_LIMITS.evidence.maximum),
    ),
    evidenceMaximum: Math.max(PANE_LIMITS.evidence.minimum, maximum(PANE_LIMITS.evidence.maximum)),
    setEvidence,
  }
}
