import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  dismissPopovers,
  restorePopoverOrigin,
  type PopoverOrigin,
} from '../components/popover-return'

export type SettingsScope = 'global' | 'repository'
export type GlobalCategory = 'appearance' | 'providers' | 'plugins' | 'agents' | 'about'

export function useSettingsNavigation(blocked: boolean | RefObject<boolean>) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<SettingsScope>('global')
  const [category, setCategory] = useState<GlobalCategory>('appearance')
  const [libraryTab, setLibraryTab] = useState<'skill' | 'mcp'>('skill')
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const origin = useRef<PopoverOrigin | null>(null)
  const isBlocked = (): boolean => (typeof blocked === 'boolean' ? blocked : blocked.current)

  const show = useCallback(
    (nextScope?: SettingsScope, source?: HTMLElement): void => {
      if (isBlocked()) return
      if (!open) origin.current = dismissPopovers(source)
      if (nextScope) setScope(nextScope)
      setOpen(true)
    },
    [blocked, open],
  )
  const close = useCallback((): void => {
    if (isBlocked() || !open) return
    setOpen(false)
  }, [blocked, open])
  const changeScope = useCallback(
    (value: SettingsScope): void => {
      if (!isBlocked()) setScope(value)
    },
    [blocked],
  )
  const changeCategory = useCallback(
    (value: GlobalCategory): void => {
      if (!isBlocked()) setCategory(value)
    },
    [blocked],
  )

  useLayoutEffect(() => {
    if (open) heading.current?.focus({ preventScroll: true })
    else if (origin.current) {
      const previous = origin.current
      origin.current = null
      restorePopoverOrigin(previous, trigger.current)
    }
  }, [open])

  return {
    open,
    scope,
    category,
    libraryTab,
    setLibraryTab,
    trigger,
    heading,
    show,
    close,
    changeScope,
    changeCategory,
  }
}
