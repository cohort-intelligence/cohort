export interface PopoverOrigin {
  focus: HTMLElement | null
  anchor?: {
    panel: HTMLElement
    invoker: HTMLButtonElement
    label: string | null
  }
}

export function showPopoverFrom(panel: HTMLElement, source: HTMLElement): void {
  const show = panel.showPopover as (options: { source: HTMLElement }) => void
  show.call(panel, { source })
}

export function dismissPopovers(source?: HTMLElement): PopoverOrigin {
  const active = document.activeElement
  const focus =
    source ?? (active instanceof HTMLElement && active !== document.body ? active : null)
  const panel = focus?.closest<HTMLElement>('.popover-panel[popover]:popover-open')
  const invoker = panel
    ? [...document.querySelectorAll<HTMLButtonElement>('button[popovertarget]')].find(
        (button) => button.popoverTargetElement === panel,
      )
    : undefined
  for (const popover of document.querySelectorAll<HTMLElement>('[popover]:popover-open'))
    popover.hidePopover()
  return {
    focus,
    ...(panel && invoker
      ? { anchor: { panel, invoker, label: invoker.getAttribute('aria-label') } }
      : {}),
  }
}

export function restorePopoverOrigin(
  origin: PopoverOrigin | null,
  fallback?: HTMLElement | null,
): void {
  const modal = document.querySelector('dialog:modal')
  const canFocus = (target: HTMLElement | null | undefined): target is HTMLElement =>
    Boolean(
      target?.isConnected &&
      (!modal || modal.contains(target)) &&
      !target.closest('[hidden], [inert]') &&
      !target.matches(':disabled') &&
      target.checkVisibility({ visibilityProperty: true }),
    )
  const anchor = origin?.anchor
  if (
    anchor &&
    anchor.invoker.popoverTargetElement === anchor.panel &&
    anchor.invoker.getAttribute('aria-label') === anchor.label &&
    canFocus(anchor.invoker)
  ) {
    if (document.querySelector('[popover]:popover-open')) return
    if (origin?.focus?.dataset.popoverReturn)
      anchor.panel.dataset.restoreFocus = origin.focus.dataset.popoverReturn
    anchor.invoker.focus({ preventScroll: true })
    showPopoverFrom(anchor.panel, anchor.invoker)
  } else if (canFocus(origin?.focus)) origin.focus.focus({ preventScroll: true })
  else if (canFocus(fallback)) fallback.focus({ preventScroll: true })
}

export function focusRestoredPopoverControl(panel: HTMLElement): void {
  const key = panel.dataset.restoreFocus
  if (!key) return
  delete panel.dataset.restoreFocus
  panel
    .querySelector<HTMLElement>(`[data-popover-return="${CSS.escape(key)}"]:not(:disabled)`)
    ?.focus({ preventScroll: true })
}
