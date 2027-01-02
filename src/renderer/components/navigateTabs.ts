import type { KeyboardEvent } from 'react'

export function navigateTabs(event: KeyboardEvent<HTMLElement>, activate = true): void {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
  const vertical = event.currentTarget.getAttribute('aria-orientation') === 'vertical'
  const previous = vertical ? 'ArrowUp' : 'ArrowLeft'
  const next = vertical ? 'ArrowDown' : 'ArrowRight'
  if (![previous, next, 'Home', 'End'].includes(event.key)) return
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
  )
  const index = tabs.findIndex((tab) => tab === event.target)
  if (index < 0) return
  event.preventDefault()
  const target =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (index + (event.key === next ? 1 : -1) + tabs.length) % tabs.length
  tabs[target]?.focus()
  if (activate) tabs[target]?.click()
}
