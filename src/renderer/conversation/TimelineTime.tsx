import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatTimelineTimestamp(createdAt: number): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

export function useTimelineTimestamp<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!visible) return
    const handlePointerDown = (event: PointerEvent) => {
      const node = ref.current
      if (!node) return
      if (event.button === 2 && event.target instanceof Node && node.contains(event.target)) return
      if (!(event.target instanceof Node) || !node.contains(event.target)) {
        setVisible(false)
      }
    }
    const handleContextMenu = (event: MouseEvent) => {
      const node = ref.current
      if (!node) return
      if (!(event.target instanceof Node) || !node.contains(event.target)) {
        setVisible(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setVisible(false)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('contextmenu', handleContextMenu, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('contextmenu', handleContextMenu, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [visible])

  const onContextMenu = (event: ReactMouseEvent<T>) => {
    event.preventDefault()
    event.stopPropagation()
    setVisible((current) => !current)
  }

  return { ref, visible, onContextMenu }
}

export function TimelineTime({ createdAt }: { createdAt: number }) {
  const date = new Date(createdAt)
  const formatted = formatTimelineTimestamp(createdAt)
  if (!formatted) return null
  return (
    <time className="timeline-time" dateTime={date.toISOString()}>
      {formatted}
    </time>
  )
}
