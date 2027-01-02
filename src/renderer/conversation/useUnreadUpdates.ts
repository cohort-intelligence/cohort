import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { errorMessage, type WorkspaceSnapshot } from '../../shared/contracts'
import { workspaceContexts } from '../../shared/personal'
import {
  acknowledgeDisplayed,
  discussionFeeds,
  isConversationAtLatest,
  observeDiscussionFeeds,
  observeUnreadFeeds,
  saveReadReceipts,
  unreadCounts,
  unreadFeeds,
  type ReadReceipts,
} from './unread-updates'

interface Options {
  snapshot: WorkspaceSnapshot | null
  initialReceipts: ReadReceipts
  viewKey: string
  displayed: ReadonlySet<string>
  visible: boolean
  atLatest: boolean
  messageArea: RefObject<HTMLDivElement | null>
  report(message: string): void
}

function foreground(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

export function useUnreadUpdates({
  snapshot,
  initialReceipts,
  viewKey,
  displayed,
  visible,
  atLatest,
  messageArea,
  report,
}: Options) {
  const [receipts, setReceipts] = useState(initialReceipts)
  const [focused, setFocused] = useState(foreground)
  const knownProjects = useRef(new Set<string>())
  const reportRef = useRef(report)
  const receiptRef = useRef(receipts)
  const persisted = useRef(initialReceipts)
  reportRef.current = report
  receiptRef.current = receipts
  const feeds = useMemo(
    () => unreadFeeds(snapshot),
    [snapshot?.projects, snapshot?.personal, snapshot?.discussions, snapshot?.activities],
  )
  const discussions = useMemo(() => discussionFeeds(feeds), [feeds])

  useEffect(() => {
    const update = (): void => setFocused(foreground())
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => {
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [])

  useLayoutEffect(() => {
    const baselineProjects = new Set(
      feeds.map((feed) => feed.projectId).filter((id) => !knownProjects.current.has(id)),
    )
    const current = feeds.find((feed) => feed.key === viewKey)
    const currentDiscussion = discussions.find(
      (feed) => feed.projectId === current?.projectId && feed.discussionId === current.discussionId,
    )
    const element = messageArea.current
    const opened = visible && focused && Boolean(element?.clientHeight)
    const reading = opened && atLatest && element && isConversationAtLatest(element)
    setReceipts((previous) => {
      let next = observeUnreadFeeds(previous, feeds, baselineProjects)
      next = observeDiscussionFeeds(next, feeds)
      if (currentDiscussion && opened)
        next = acknowledgeDisplayed(next, currentDiscussion, displayed)
      if (!current || !reading) return next
      for (const feed of feeds)
        if (feed.projectId === current.projectId && feed.discussionId === current.discussionId)
          next = acknowledgeDisplayed(next, feed, displayed)
      return next
    })
    if (snapshot)
      for (const project of workspaceContexts(snapshot)) knownProjects.current.add(project.id)
  }, [
    feeds,
    discussions,
    snapshot?.projects,
    snapshot?.personal,
    viewKey,
    displayed,
    visible,
    atLatest,
    focused,
    messageArea,
  ])

  useEffect(() => {
    const persist = (): void => {
      if (persisted.current === receiptRef.current) return
      try {
        saveReadReceipts(receiptRef.current)
        persisted.current = receiptRef.current
      } catch (failure) {
        reportRef.current(`Unread status could not be saved: ${errorMessage(failure)}`)
      }
    }
    const timer = window.setTimeout(persist, 250)
    window.addEventListener('beforeunload', persist)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('beforeunload', persist)
    }
  }, [receipts])

  const counts = useMemo(
    () => unreadCounts(receipts, [...feeds, ...discussions]),
    [receipts, feeds, discussions],
  )
  const byDiscussion: Record<string, boolean> = {}
  const byAgent: Record<string, number> = {}
  const currentFeed = feeds.find((feed) => feed.key === viewKey)
  const discussionId = currentFeed?.discussionId
  const unreadIds = new Set<string>()
  for (const feed of discussions) {
    if (feed.projectId === snapshot?.activeProjectId)
      byDiscussion[feed.discussionId] = (counts[feed.key] ?? 0) > 0
  }
  for (const feed of feeds) {
    if (feed.projectId !== currentFeed?.projectId || feed.discussionId !== discussionId) continue
    byAgent[feed.memberId] = counts[feed.key] ?? 0
    for (const [id, version] of Object.entries(feed.entries))
      if (receipts[feed.key]?.[id] !== version) unreadIds.add(id)
  }
  return {
    current: [...unreadIds].filter((id) => displayed.has(id)).length,
    unreadIds,
    byDiscussion,
    byAgent,
  }
}
