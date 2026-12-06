import { useLayoutEffect, useRef, type ReactNode } from 'react'
import './conversation-plugins.css'

export function ConversationPluginPanel({
  id,
  titleId,
  requestClose,
  children,
}: {
  id: string
  titleId: string
  requestClose(): void
  children: ReactNode
}) {
  const region = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = region.current
    if (element?.checkVisibility() && !element.closest('[inert]'))
      element.focus({ preventScroll: true })
  }, [])

  return (
    <section
      ref={region}
      id={id}
      className="conversation-plugin-panel"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing)
          return
        event.preventDefault()
        event.stopPropagation()
        requestClose()
      }}
    >
      {children}
    </section>
  )
}
