import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Activity, Discussion, TeamMember } from '../../shared/contracts'
import type { WorkspaceView } from '../../shared/tabs'
import type { WorkspaceModal } from '../workspace/modal-commands'
import { isConversationAtLatest } from './unread-updates'

interface Options {
  ui: WorkspaceView
  viewKey: string
  discussion: Discussion | undefined
  activities: Activity[]
  member: TeamMember | undefined
  pending: boolean
  settingsOpen: boolean
  evidenceOpen: boolean
  evidenceExpanded: boolean
  conversationHidden?: boolean
  hasTranscript: boolean
  pendingMessageId?: string
  focusDiscussion: RefObject<string | null>
  modal: WorkspaceModal | null
}

export function useConversationLayout({
  ui,
  viewKey,
  discussion,
  activities,
  member,
  pending,
  settingsOpen,
  evidenceOpen,
  evidenceExpanded,
  conversationHidden = false,
  hasTranscript,
  pendingMessageId,
  focusDiscussion,
  modal,
}: Options) {
  const messageArea = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const following = useRef(true)
  const revealedMessage = useRef<string | undefined>(undefined)
  const [atLatest, setAtLatest] = useState(true)
  const uiRef = useRef(ui)
  uiRef.current = ui

  const trackScroll = (): boolean => {
    const element = messageArea.current
    if (!element || !element.clientHeight) return false
    following.current = isConversationAtLatest(element)
    setAtLatest(following.current)
    return true
  }

  const jumpToLatest = (): void => {
    const element = messageArea.current
    if (!element || !element.clientHeight) return
    element.scrollTop = element.scrollHeight
    trackScroll()
  }

  const syncDockHeight = (allowFollow: boolean): void => {
    const dockElement = dock.current
    const host = dockElement?.parentElement
    const area = messageArea.current
    if (!dockElement || !host || !area || !area.clientHeight) return
    const height = Math.ceil(dockElement.getBoundingClientRect().height)
    const previous = Number.parseInt(host.style.getPropertyValue('--conversation-dock-height'), 10)
    host.style.setProperty('--conversation-dock-height', `${height}px`)
    if (
      allowFollow &&
      Number.isFinite(previous) &&
      previous > 0 &&
      height > 0 &&
      height !== previous &&
      following.current
    ) {
      area.scrollTop = area.scrollHeight
      trackScroll()
    }
  }

  useLayoutEffect(() => {
    syncDockHeight(false)
    const element = messageArea.current
    if (element && viewKey && element.clientHeight) {
      element.scrollTop = uiRef.current.scrolls[viewKey] ?? element.scrollHeight
      trackScroll()
    } else setAtLatest(false)
  }, [viewKey, settingsOpen, evidenceOpen, evidenceExpanded, conversationHidden, hasTranscript])

  useLayoutEffect(() => {
    const dockElement = dock.current
    if (!dockElement) return
    const observer = new ResizeObserver(() => syncDockHeight(true))
    observer.observe(dockElement)
    return () => {
      observer.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    if (
      discussion?.id === focusDiscussion.current &&
      !pending &&
      !settingsOpen &&
      !conversationHidden &&
      !modal &&
      composer.current
    ) {
      composer.current.focus()
      focusDiscussion.current = null
    }
  }, [discussion?.id, pending, settingsOpen, conversationHidden, modal])

  useLayoutEffect(() => {
    const element = messageArea.current
    const revealSend = pendingMessageId && pendingMessageId !== revealedMessage.current
    if (element && element.clientHeight && (following.current || revealSend)) {
      if (revealSend) revealedMessage.current = pendingMessageId
      jumpToLatest()
    }
  }, [discussion?.messages, activities, member?.id, pendingMessageId])

  useLayoutEffect(() => {
    const element = messageArea.current
    if (!element || !viewKey) return
    const observer = new ResizeObserver(() => {
      if (!element.clientHeight) {
        setAtLatest(false)
        return
      }
      element.scrollTop = following.current
        ? element.scrollHeight
        : (uiRef.current.scrolls[viewKey] ?? element.scrollTop)
      trackScroll()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [viewKey, settingsOpen, hasTranscript])

  return { messageArea, dock, composer, atLatest, trackScroll, jumpToLatest }
}
