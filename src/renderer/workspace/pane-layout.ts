export function clampPaneWidth(width: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(width, minimum), Math.max(minimum, maximum))
}

export const PANE_LIMITS = {
  navigation: { minimum: 180, maximum: 320, initial: 224 },
  evidence: { minimum: 350, maximum: 800, initial: 460 },
  conversation: 350,
  collapsed: 52,
  fullEvidenceBreakpoint: 1100,
} as const
