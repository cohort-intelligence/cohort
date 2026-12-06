import { useRef } from 'react'
import { clampPaneWidth } from './pane-layout'

interface Props {
  label: string
  width: number
  minimum: number
  maximum: number
  side: 'left' | 'right'
  resize(width: number): void
}

export function PaneResizeHandle({ label, width, minimum, maximum, side, resize }: Props) {
  const drag = useRef<{ x: number; width: number; pointerId: number } | null>(null)
  const direction = side === 'right' ? 1 : -1
  const move = (next: number): void => resize(clampPaneWidth(next, minimum, maximum))
  return (
    <div
      className={`pane-resizer ${side}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={width}
      title="Drag or use arrow keys to resize"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        drag.current = { x: event.clientX, width, pointerId: event.pointerId }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId === event.pointerId)
          move(drag.current.width + (event.clientX - drag.current.x) * direction)
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId)
        drag.current = null
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          move(width + (event.key === 'ArrowRight' ? 16 : -16) * direction)
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          move(event.key === 'Home' ? minimum : maximum)
        }
      }}
    />
  )
}
