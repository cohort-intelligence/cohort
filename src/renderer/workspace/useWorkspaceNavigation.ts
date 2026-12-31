import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { errorMessage, type Project, type WorkspaceSnapshot } from '../../shared/contracts'
import { discussionSelection, reconcileWorkspaceView, type WorkspaceView } from '../../shared/tabs'
import { workspaceContexts } from '../../shared/personal'
import { saveWorkspaceUI } from './ui-storage'
import { ATTACHMENT_LIMITS, uniqueAttachments, type Attachment } from '../../shared/attachments'

export function useWorkspaceNavigation(
  initialUI: WorkspaceView,
  snapshot: WorkspaceSnapshot | null,
  snapshotRef: RefObject<WorkspaceSnapshot | null>,
  project: Project | undefined,
  report: (message: string) => void,
) {
  const [ui, setUI] = useState(initialUI)
  // Scroll positions are live layout data, not render state.
  const scrolls = useRef({ ...initialUI.scrolls })
  const currentUI = useRef(ui)
  const savedUI = useRef<WorkspaceView | null>(null)
  const scrollDirty = useRef(false)
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reportRef = useRef(report)
  currentUI.current = ui
  reportRef.current = report
  const persist = useCallback((): void => {
    if (scrollTimer.current !== null) clearTimeout(scrollTimer.current)
    scrollTimer.current = null
    if (savedUI.current === currentUI.current && !scrollDirty.current) return
    try {
      saveWorkspaceUI({ ...currentUI.current, scrolls: scrolls.current })
      savedUI.current = currentUI.current
      scrollDirty.current = false
    } catch (failure) {
      reportRef.current(`View state could not be saved: ${errorMessage(failure)}`)
    }
  }, [])

  const selectDiscussion = (id: string, memberId?: string): void => {
    const latest = snapshotRef.current
    const target = latest?.discussions.find((item) => item.id === id)
    if (!latest || !target) return
    const owner = workspaceContexts(latest).find((item) => item.id === target.projectId)
    if (!owner) return
    setUI((current) => ({
      ...current,
      projects: {
        ...current.projects,
        [owner.id]: discussionSelection(
          owner,
          current.projects[owner.id],
          id,
          memberId ??
            (current.projects[owner.id]?.discussionId === id
              ? current.projects[owner.id]?.memberId
              : null) ??
            owner.team.coordinatorId,
        ),
      },
    }))
  }
  const selectAgent = (
    memberId: string,
    expected?: { discussionId: string; recipientId: string },
  ): void => {
    if (!project) return
    setUI((current) => {
      const selection = current.projects[project.id]
      if (
        expected &&
        (selection?.discussionId !== expected.discussionId ||
          selection.memberId !== expected.recipientId)
      )
        return current
      return {
        ...current,
        projects: {
          ...current.projects,
          [project.id]: {
            ...current.projects[project.id],
            discussionId: current.projects[project.id]?.discussionId ?? null,
            memberId,
          },
        },
      }
    })
  }
  const clearDiscussionSelection = (projectId: string): void => {
    setUI((current) => ({
      ...current,
      projects: {
        ...current.projects,
        [projectId]: {
          discussionId: null,
          memberId: current.projects[projectId]?.memberId ?? null,
        },
      },
    }))
  }

  useEffect(() => {
    persist()
  }, [ui, persist])

  useEffect(() => {
    window.addEventListener('beforeunload', persist)
    window.addEventListener('pagehide', persist)
    return () => {
      persist()
      window.removeEventListener('beforeunload', persist)
      window.removeEventListener('pagehide', persist)
    }
  }, [persist])

  useEffect(() => {
    if (!snapshot) return
    setUI((current) => reconcileWorkspaceView(current, snapshot))
  }, [snapshot?.projects, snapshot?.personal, snapshot?.discussions])

  const changeDraft = (viewKey: string, content: string): void =>
    setUI((current) => ({
      ...current,
      drafts: { ...current.drafts, [viewKey]: content },
    }))
  const clearSentDraft = (viewKey: string, text: string): void =>
    setUI((current) => ({
      ...current,
      drafts: {
        ...current.drafts,
        [viewKey]: current.drafts[viewKey] === text ? '' : (current.drafts[viewKey] ?? ''),
      },
    }))
  const changeImages = (key: string, update: (current: Attachment[]) => Attachment[]): void =>
    setUI((current) => {
      const images = uniqueAttachments(update(current.imageDrafts?.[key] ?? []))
      if (images.length > ATTACHMENT_LIMITS.count) {
        queueMicrotask(() =>
          report('Attach at most 20 images to one message. Remove an image before adding more.'),
        )
        return current
      }
      return { ...current, imageDrafts: { ...current.imageDrafts, [key]: images } }
    })
  const clearSentImages = (key: string, images: readonly Attachment[]): void => {
    const ids = new Set(images.map((image) => image.id))
    changeImages(key, (current) => current.filter((image) => !ids.has(image.id)))
  }
  const changeLinks = (key: string, update: (current: readonly string[]) => string[]): void =>
    setUI((current) => ({
      ...current,
      linkDrafts: { ...current.linkDrafts, [key]: update(current.linkDrafts?.[key] ?? []) },
    }))
  const clearSentLinks = (key: string, links: readonly string[]): void => {
    if (!links.length) return
    const sent = new Set(links)
    changeLinks(key, (current) => current.filter((link) => !sent.has(link)))
  }
  const rememberScroll = useCallback(
    (viewKey: string, position: number): void => {
      if (scrolls.current[viewKey] === position) return
      scrolls.current[viewKey] = position
      scrollDirty.current = true
      if (scrollTimer.current === null) scrollTimer.current = setTimeout(persist, 150)
    },
    [persist],
  )
  const clearDiscussionData = useCallback((projectId: string, discussionId: string): void => {
    const matchesDiscussion = (key: string): boolean => {
      try {
        const parsed: unknown = JSON.parse(key)
        return (
          Array.isArray(parsed) &&
          parsed.length === 3 &&
          parsed[0] === projectId &&
          parsed[1] === discussionId
        )
      } catch {
        return false
      }
    }
    const prune = <T>(record: Record<string, T> | undefined): Record<string, T> | undefined => {
      if (!record) return record
      let changed = false
      const next: Record<string, T> = {}
      for (const [key, value] of Object.entries(record)) {
        if (matchesDiscussion(key)) changed = true
        else next[key] = value
      }
      return changed ? next : record
    }
    for (const key of Object.keys(scrolls.current)) {
      if (matchesDiscussion(key)) {
        delete scrolls.current[key]
        scrollDirty.current = true
      }
    }
    setUI((current) => {
      const drafts = prune(current.drafts) ?? {}
      const imageDrafts = prune(current.imageDrafts)
      const linkDrafts = prune(current.linkDrafts)
      if (
        drafts === current.drafts &&
        imageDrafts === current.imageDrafts &&
        linkDrafts === current.linkDrafts
      )
        return current
      return {
        ...current,
        drafts,
        ...(imageDrafts !== undefined ? { imageDrafts } : {}),
        ...(linkDrafts !== undefined ? { linkDrafts } : {}),
      }
    })
  }, [])
  // Layout observers must see the last render, not live browser scroll anchoring.
  const view = { ...ui, scrolls: { ...scrolls.current } }

  return {
    ui: view,
    selectDiscussion,
    clearDiscussionSelection,
    clearDiscussionData,
    selectAgent,
    changeDraft,
    clearSentDraft,
    changeImages,
    clearSentImages,
    changeLinks,
    clearSentLinks,
    rememberScroll,
  }
}
