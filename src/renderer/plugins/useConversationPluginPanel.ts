import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Activity } from '../../shared/contracts'
import type { PluginProposal } from '../../shared/conversation-plugins'
import type { McpPlugin } from '../../shared/plugin-library'
import type { PluginImportTarget } from './plugin-import-target'

type Request =
  | { type: 'setup'; proposal: PluginProposal; target?: PluginImportTarget }
  | { type: 'credentials'; plugin: McpPlugin }

interface Panel {
  viewKey: string
  activityId: string
  cardId?: string
  request: Request
  trigger: HTMLButtonElement
}

function canFocus(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element?.isConnected &&
    !element.closest('[hidden], [inert]') &&
    !element.matches(':disabled') &&
    element.checkVisibility(),
  )
}

export function useConversationPluginPanel(
  viewKey: string,
  composer: RefObject<HTMLTextAreaElement | null>,
) {
  const id = useId()
  const [panel, setPanel] = useState<Panel | null>(null)
  if (panel && panel.viewKey !== viewKey) setPanel(null)
  const current = useRef({ viewKey, panel })
  useLayoutEffect(() => {
    current.current = { viewKey, panel }
  }, [viewKey, panel])

  const open = (activityId: string, trigger: HTMLButtonElement, request: Request) => {
    if (!viewKey) return
    if (!panel)
      setPanel({
        viewKey,
        activityId,
        request,
        trigger,
        cardId: trigger.closest('.conversation-plugin-card')?.id,
      })
    else if (panel.activityId === activityId)
      document.getElementById(id)?.focus({ preventScroll: true })
  }
  const close = () => {
    if (!panel || current.current.panel !== panel) return
    const focused = document.activeElement
    const restore =
      focused === document.body || Boolean(focused?.closest('.conversation-plugin-panel'))
    setPanel(null)
    if (!restore) return
    requestAnimationFrame(() => {
      if (
        current.current.viewKey !== panel.viewKey ||
        current.current.panel ||
        document.activeElement !== document.body ||
        document.querySelector('dialog:modal')
      )
        return
      const card = panel.cardId ? document.getElementById(panel.cardId) : null
      const summary = card?.querySelector<HTMLElement>(':scope > summary')
      const collapsed = card instanceof HTMLDetailsElement && !card.open
      const target = [collapsed ? null : panel.trigger, summary ?? card, composer.current].find(
        canFocus,
      )
      target?.focus({ preventScroll: true })
    })
  }
  return {
    id,
    panel,
    close,
    review(activity: Activity, trigger: HTMLButtonElement) {
      const proposal = activity.pluginSetup?.proposal
      if (!proposal) return
      open(activity.id, trigger, {
        type: 'setup',
        proposal,
        target: proposal.memberId
          ? { projectId: activity.projectId, memberId: proposal.memberId }
          : undefined,
      })
    },
    repair(activityId: string, plugin: McpPlugin, trigger: HTMLButtonElement) {
      open(activityId, trigger, { type: 'credentials', plugin })
    },
  }
}
