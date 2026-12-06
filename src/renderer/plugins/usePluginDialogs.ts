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
  | { type: 'tools'; projectId?: string; target?: PluginImportTarget }
  | { type: 'update'; pluginId?: string }
) &
  Pick<PluginDialogOptions, 'mode'>

export function usePluginDialogs(projectId: string | undefined) {
  const [request, setRequest] = useState<PluginRequest | null>(null)
  const origin = useRef<PopoverOrigin | null>(null)
  const active = useRef(false)
  const begin = useCallback((source?: HTMLElement) => {
    if (!active.current) origin.current = dismissPopovers(source)
    active.current = true
  }, [])
  const close = useCallback(() => {
    setRequest(null)
    active.current = false
    const previous = origin.current
    requestAnimationFrame(() => {
      if (origin.current !== previous || active.current) return
      origin.current = null
      restorePopoverOrigin(previous)
    })
  }, [])
  const add = useCallback<PluginLibraryActions['add']>(
    (type, target, options) => {
      begin(options?.source)
      setRequest({ type, target, mode: options?.mode })
    },
    [begin],
  )
  const importFromTools = useCallback<PluginLibraryActions['importFromTools']>(
    (target, options) => {
      begin(options?.source)
      setRequest({
        type: 'tools',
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
