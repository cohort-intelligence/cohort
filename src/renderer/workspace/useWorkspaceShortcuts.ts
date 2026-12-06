import { useEffect } from 'react'
import type { WorkspaceModal } from './modal-commands'

interface Options {
  tabIds: string[]
  projectId: string | undefined
  memberId: string | undefined
  pending: boolean
  modal: WorkspaceModal | null
  settingsOpen: boolean
  settingsBlocked: boolean
  dialogOpen?: boolean
  openSettings(): void
  closeSettings(): void
  openProject(): void
  createDiscussion(): Promise<void>
  selectAgent(memberId: string): void
}

export function useWorkspaceShortcuts({
  tabIds,
  projectId,
  memberId,
  pending,
  modal,
  settingsOpen,
  settingsBlocked,
  dialogOpen = false,
  openSettings,
  closeSettings,
  openProject,
  createDiscussion,
  selectAgent,
}: Options): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return
      if (dialogOpen || document.querySelector('dialog:modal')) return
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        if (!settingsBlocked) openSettings()
        return
      }
      if (settingsOpen) {
        if (event.key === 'Escape' && !settingsBlocked) {
          event.preventDefault()
          closeSettings()
        }
        return
      }
      if (event.target instanceof Element && event.target.closest('.terminal-host')) return
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() === 'o' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        if (!pending && !settingsBlocked && !modal) openProject()
      } else if (event.key.toLowerCase() === 'n' && projectId) {
        event.preventDefault()
        void createDiscussion()
      } else if (event.key === 'Tab' && tabIds.length > 1) {
        event.preventDefault()
        const index = tabIds.indexOf(memberId ?? '')
        selectAgent(tabIds[(index + (event.shiftKey ? -1 : 1) + tabIds.length) % tabIds.length]!)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [
    tabIds.join(','),
    projectId,
    memberId,
    pending,
    modal,
    settingsOpen,
    settingsBlocked,
    dialogOpen,
    openSettings,
    closeSettings,
    openProject,
  ])
}
