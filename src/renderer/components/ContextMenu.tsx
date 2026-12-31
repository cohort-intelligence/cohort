import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { showPopoverFrom } from './popover-return'

export interface OpenContextMenu<T extends { id: string }> {
  item: T
  source: 'button' | 'context'
  requestId: number
  scrollTop: number
  anchor: { kind: 'element'; element: HTMLElement } | { kind: 'point'; x: number; y: number }
}

export function focusWithoutRing(element: HTMLElement | null): void {
  if (!element) return
  ;(
    element as HTMLElement & {
      focus(options?: FocusOptions & { focusVisible?: boolean }): void
    }
  ).focus({ preventScroll: true, focusVisible: false })
}

function showAnchoredPopover(panel: HTMLElement, source: HTMLElement): void {
  if (panel.matches(':popover-open')) panel.hidePopover()
  showPopoverFrom(panel, source)
  if (!CSS.supports('position-area', 'block-end span-inline-end')) {
    const anchor = source.getBoundingClientRect()
    const box = panel.getBoundingClientRect()
    const margin = 8
    const top =
      anchor.bottom + box.height <= window.innerHeight - margin
        ? anchor.bottom
        : Math.max(margin, anchor.top - box.height)
    const left = Math.min(
      Math.max(margin, anchor.left),
      Math.max(margin, window.innerWidth - box.width - margin),
    )
    panel.style.left = `${left}px`
    panel.style.top = `${top}px`
  }
}

export function useAnchoredContextMenu<T extends { id: string }>({
  items,
  disabled,
  hidden = false,
  scrollContainer,
}: {
  items: readonly T[]
  disabled: boolean
  hidden?: boolean
  scrollContainer?: RefObject<HTMLElement | null>
}) {
  const menuId = useId()
  const menuPanel = useRef<HTMLDivElement>(null)
  const menuGroup = useRef<HTMLDivElement>(null)
  const pointAnchor = useRef<HTMLSpanElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const enterOnOpen = useRef(false)
  const suppressReopen = useRef(false)
  const requestCounter = useRef(0)
  const pendingContext = useRef<AbortController | null>(null)
  const [openMenu, setOpenMenu] = useState<OpenContextMenu<T> | null>(null)

  const currentItem = openMenu
    ? (items.find((entry) => entry.id === openMenu.item.id) ?? null)
    : null

  const focusFirstMenuItem = (): void => {
    menuGroup.current
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus({ preventScroll: true })
  }

  const closeMenu = (restoreFocus: boolean, fromPointer = false): void => {
    pendingContext.current?.abort()
    const target = restoreFocus ? returnFocus.current : null
    if (target) {
      if (fromPointer) focusWithoutRing(target)
      else target.focus({ preventScroll: true })
    }
    if (menuPanel.current?.matches(':popover-open')) menuPanel.current.hidePopover()
    setOpenMenu(null)
  }

  useEffect(() => {
    if (disabled || hidden) pendingContext.current?.abort()
    if ((disabled || hidden || (openMenu && !currentItem)) && openMenu) {
      if (menuPanel.current?.matches(':popover-open')) menuPanel.current.hidePopover()
      setOpenMenu(null)
    }
  }, [disabled, hidden, openMenu, currentItem])
  useEffect(() => () => pendingContext.current?.abort(), [])

  useLayoutEffect(() => {
    if (!openMenu || !currentItem || !menuPanel.current) return
    const anchor =
      openMenu.anchor.kind === 'element' ? openMenu.anchor.element : pointAnchor.current
    if (!anchor) return
    if (openMenu.anchor.kind === 'point' && pointAnchor.current) {
      pointAnchor.current.style.left = `${openMenu.anchor.x}px`
      pointAnchor.current.style.top = `${openMenu.anchor.y}px`
    }
    showAnchoredPopover(menuPanel.current, anchor)
    if (enterOnOpen.current) {
      enterOnOpen.current = false
      focusFirstMenuItem()
    }
  }, [openMenu?.requestId])

  const openFromButton = (button: HTMLButtonElement, item: T, fromKeyboard: boolean): void => {
    if (disabled) return
    pendingContext.current?.abort()
    returnFocus.current = button
    enterOnOpen.current = fromKeyboard
    requestCounter.current += 1
    if (!fromKeyboard) focusWithoutRing(button)
    setOpenMenu({
      item,
      source: 'button',
      requestId: requestCounter.current,
      scrollTop: scrollContainer?.current?.scrollTop ?? 0,
      anchor: { kind: 'element', element: button },
    })
  }

  const openFromContextMenu = (event: ReactMouseEvent<HTMLElement>, item: T): void => {
    if (disabled) return
    event.preventDefault()
    pendingContext.current?.abort()
    const fromKeyboard = event.clientX === 0 && event.clientY === 0
    const target = event.currentTarget
    const anchor: OpenContextMenu<T>['anchor'] =
      fromKeyboard || target.closest(':popover-open')
        ? { kind: 'element', element: target }
        : { kind: 'point', x: event.clientX, y: event.clientY }
    const scrollTop = scrollContainer?.current?.scrollTop ?? 0
    const open = (): void => {
      if (!target.isConnected || (scrollContainer?.current?.scrollTop ?? 0) !== scrollTop) return
      returnFocus.current = target
      enterOnOpen.current = fromKeyboard
      requestCounter.current += 1
      if (!fromKeyboard) focusWithoutRing(target)
      setOpenMenu({ item, source: 'context', requestId: requestCounter.current, scrollTop, anchor })
    }
    if (!event.buttons) {
      open()
      return
    }
    // macOS can dispatch contextmenu on pointerdown; the same pointerup would light-dismiss it.
    const pending = new AbortController()
    pendingContext.current = pending
    const options = { capture: true, signal: pending.signal }
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.buttons) return
        pending.abort()
        open()
      },
      options,
    )
    window.addEventListener('pointercancel', () => pending.abort(), options)
    window.addEventListener('blur', () => pending.abort(), options)
  }

  const triggerHandlers = (item: T) => {
    const isMenuOpen = openMenu?.item.id === item.id
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (event.button === 0) event.preventDefault()
        suppressReopen.current = isMenuOpen && openMenu?.source === 'button'
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          event.stopPropagation()
          if (isMenuOpen) focusFirstMenuItem()
          else openFromButton(event.currentTarget, item, true)
        }
      },
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
        const wasOpen = suppressReopen.current || (isMenuOpen && openMenu?.source === 'button')
        suppressReopen.current = false
        if (wasOpen) {
          closeMenu(false)
          return
        }
        openFromButton(event.currentTarget, item, event.detail === 0)
      },
    }
  }

  const handleScroll = (scrollTop: number): void => {
    if (openMenu && scrollTop !== openMenu.scrollTop) closeMenu(false)
  }

  const renderMenu = (
    ariaLabel: (item: T) => string,
    children: (item: T, origin: HTMLElement | null) => ReactNode,
  ): ReactNode => {
    const menuNode = openMenu && currentItem && (
      <div
        key={openMenu.requestId}
        id={menuId}
        ref={menuPanel}
        popover="auto"
        className="context-menu"
        onToggle={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.newState === 'closed') {
            enterOnOpen.current = false
            const closedId = openMenu.requestId
            setOpenMenu((current) => (current?.requestId === closedId ? null : current))
          }
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            closeMenu(true, false)
            return
          }
          if (event.key === 'Tab') {
            closeMenu(false)
            return
          }
          if (event.altKey || event.ctrlKey || event.metaKey) return
          const buttons = [
            ...(menuGroup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
              []),
          ]
          if (!buttons.length) return
          const current = buttons.findIndex((button) => button === document.activeElement)
          let next = -1
          if (event.key === 'Home') next = 0
          else if (event.key === 'End') next = buttons.length - 1
          else if (event.key === 'ArrowDown') next = (current + 1) % buttons.length
          else if (event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length
          if (next >= 0) {
            event.preventDefault()
            buttons[next]?.focus({ preventScroll: true })
          }
        }}
      >
        <div
          ref={menuGroup}
          role="menu"
          aria-label={ariaLabel(currentItem)}
          className="context-menu-items"
        >
          {children(currentItem, returnFocus.current)}
        </div>
      </div>
    )
    return (
      <>
        <span ref={pointAnchor} className="context-menu-anchor" aria-hidden="true" />
        {menuNode &&
          (typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode)}
      </>
    )
  }

  return {
    openMenu,
    openFromButton,
    openFromContextMenu,
    closeMenu,
    focusFirstMenuItem,
    triggerHandlers,
    handleScroll,
    renderMenu,
  }
}
