import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { Discussion, WorkspaceSnapshot } from '../../shared/contracts'
import type { WorkbenchMode } from '../../shared/workbench'
import type { Workbench } from '../workbench/useWorkbench'

interface Options {
  projectHomeOpen: boolean
  personal: boolean
  discussion: Discussion | undefined
  viewKey: string
  pending: boolean
  settingsOpen: boolean
  modalOpen: boolean
  pluginOpen: boolean
  workbenchVisible: boolean
  workbenchMode: WorkbenchMode | undefined
  composer: RefObject<HTMLTextAreaElement | null>
  snapshotRef: RefObject<WorkspaceSnapshot | null>
  workbench: Pick<
    Workbench,
    'id' | 'directoryKey' | 'view' | 'context' | 'dimensions' | 'closeRequest' | 'hide' | 'change'
  >
}

function availableFocus(target: HTMLElement | null): target is HTMLElement {
  return Boolean(
    target?.isConnected &&
    !target.closest('[hidden], [inert]') &&
    !target.matches(':disabled') &&
    target.checkVisibility(),
  )
}

export function useWorkspaceFocus({
  projectHomeOpen,
  personal,
  discussion,
  viewKey,
  pending,
  settingsOpen,
  modalOpen,
  pluginOpen,
  workbenchVisible,
  workbenchMode,
  composer,
  snapshotRef,
  workbench,
}: Options) {
  const lastFocus = useRef<HTMLElement | null>(null)
  const regionFocus = useRef<{
    conversation: HTMLElement | null
    workbench: HTMLElement | null
  }>({ conversation: null, workbench: null })
  const focusedPersonal = useRef<string | null>(null)
  const fullscreen = workbenchMode === 'compact' || workbenchMode === 'expanded'

  useEffect(() => {
    const remember = (event: FocusEvent): void => {
      if (!(event.target instanceof HTMLElement) || event.target === document.body) return
      const target = event.target
      lastFocus.current = target
      if (target.closest('.workbench-pane, .workbench-header'))
        regionFocus.current.workbench = target
      else if (target.closest('.work-area, .conversation-dock'))
        regionFocus.current.conversation = target
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])

  useLayoutEffect(() => {
    if (projectHomeOpen || settingsOpen || modalOpen || pluginOpen || workbench.closeRequest) return
    const previous = lastFocus.current
    if (previous && !availableFocus(previous)) {
      const remembered = workbenchVisible
        ? regionFocus.current.workbench
        : regionFocus.current.conversation
      const fallback = workbenchVisible
        ? (document.getElementById(`${workbench.id}-tab-${workbench.view.active}`) ??
          document.querySelector<HTMLButtonElement>('.workbench-header button:not(:disabled)'))
        : availableFocus(composer.current)
          ? composer.current
          : document.querySelector<HTMLButtonElement>('[aria-label="Workspace tools"]')
      const target = availableFocus(remembered) ? remembered : fallback
      target?.focus({ preventScroll: true })
    }
  }, [
    projectHomeOpen,
    settingsOpen,
    viewKey,
    workbench.directoryKey,
    workbenchMode,
    workbench.view.active,
    workbench.view.tabs,
    workbench.closeRequest,
  ])

  useLayoutEffect(() => {
    if (projectHomeOpen) return
    if (!personal) {
      focusedPersonal.current = null
      return
    }
    if (
      !discussion ||
      discussion.archived ||
      pending ||
      settingsOpen ||
      modalOpen ||
      pluginOpen ||
      !workbench.context ||
      focusedPersonal.current === viewKey
    )
      return
    if (
      document.activeElement?.closest('.workbench-pane, .workbench-header') ||
      document.querySelector('[popover]:popover-open')
    ) {
      focusedPersonal.current = viewKey
      return
    }
    if (fullscreen) {
      if (workbench.dimensions.compact) workbench.hide()
      else workbench.change((previous) => ({ ...previous, expanded: false }))
      return
    }
    if (availableFocus(composer.current)) {
      composer.current.focus({ preventScroll: true })
      focusedPersonal.current = viewKey
    }
  }, [
    projectHomeOpen,
    personal,
    discussion?.id,
    viewKey,
    pending,
    settingsOpen,
    modalOpen,
    pluginOpen,
    workbench.context,
    fullscreen,
  ])

  const hideWorkbench = (): void => {
    workbench.hide()
    requestAnimationFrame(() => {
      const target = availableFocus(regionFocus.current.conversation)
        ? regionFocus.current.conversation
        : availableFocus(composer.current)
          ? composer.current
          : document.querySelector<HTMLButtonElement>('[aria-label="Workspace tools"]')
      target?.focus({ preventScroll: true })
    })
  }
  const afterDiscussionCreated = (): void => {
    if (personal && snapshotRef.current?.activeProjectId === null)
      requestAnimationFrame(() => {
        if (
          !document.activeElement?.closest('.workbench-pane, .workbench-header') &&
          availableFocus(composer.current)
        )
          composer.current.focus({ preventScroll: true })
      })
  }
  return { hideWorkbench, afterDiscussionCreated }
}
