import { useCallback, useState, type RefCallback } from 'react'

export function useElementWidth(): [RefCallback<HTMLElement>, number] {
  const [width, setWidth] = useState(0)
  const ref = useCallback<RefCallback<HTMLElement>>((element) => {
    if (!element) return
    const initial = element.getBoundingClientRect().width
    if (initial > 0) setWidth(initial)
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}
