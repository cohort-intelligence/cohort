import { useCallback, useRef, useState } from 'react'
import {
  dismissPopovers,
  restorePopoverOrigin,
  type PopoverOrigin,
} from '../components/popover-return'
import type { PluginImportTarget } from './plugin-import-target'
import type { PluginDialogOptions, PluginLibraryActions } from './PluginLibraryContext'

export type PluginRequest = (
  | {
      type: 'skill' | 'mcp'
      target?: PluginImportTarget
    }
  | { type: 'tools'; projectId?: string; target?: PluginImportTarget; kind?: 'skill' | 'mcp' }
  | { type: 'update'; pluginId?: string }
) &
  Pick<PluginDialogOptions, 'mode' | 'configure'>

export function usePluginDialogs(projectId: string | undefined) {
  const [request, setRequest] = useState<PluginRequest | null>(null)
  const origin = useRef<PopoverOrigin | null>(null)
  const active = useRef(false)
  const begin = useCallback((source?: HTMLElement) => {
    if (!active.current) origin.current = dismissPopovers(source)
    active.current = true
  }, [])
  const close = useCallback((restoreFocus = true) => {
    setRequest(null)
    active.current = false
    const previous = origin.current
    requestAnimationFrame(() => {
      if (origin.current !== previous || active.current) return
      origin.current = null
      if (restoreFocus) restorePopoverOrigin(previous)
    })
  }, [])
  const add = useCallback<PluginLibraryActions['add']>(
    (type, target, options) => {
      begin(options?.source)
      setRequest({ type, target, mode: options?.mode, configure: options?.configure })
    },
    [begin],
  )
  const importFromTools = useCallback<PluginLibraryActions['importFromTools']>(
    (target, options) => {
      begin(options?.source)
      setRequest({
        type: 'tools',
        kind: options?.kind,
        configure: options?.configure,
        projectId: target?.projectId ?? projectId,
        target,
        mode: options?.mode,
      })
    },
    [begin, projectId],
  )
  const update = useCallback<PluginLibraryActions['update']>(
    (pluginId, source) => {
      begin(source)
      setRequest({ type: 'update', pluginId })
    },
    [begin],
  )
  return { request, close, add, importFromTools, update }
}
