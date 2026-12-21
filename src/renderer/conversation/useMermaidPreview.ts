import { useEffect, useState, useSyncExternalStore } from 'react'
import { APPEARANCE, type ColorScheme } from '../../shared/settings'
import { requestMermaidPreview, type MermaidResult } from './mermaid-client'

export type MermaidPreview = MermaidResult | { kind: 'streaming' } | { kind: 'loading' }

function getColorScheme(): ColorScheme {
  return document.documentElement.dataset.theme === APPEARANCE.light
    ? APPEARANCE.light
    : APPEARANCE.dark
}

function subscribeColorScheme(notify: () => void): () => void {
  const observer = new MutationObserver(notify)
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

export function useMermaidPreview(code: string, streaming: boolean): MermaidPreview {
  const colorScheme = useSyncExternalStore(subscribeColorScheme, getColorScheme)
  const [preview, setPreview] = useState<{
    code: string
    colorScheme: ColorScheme
    result: MermaidResult
  } | null>(null)

  useEffect(() => {
    if (streaming) return
    const controller = new AbortController()
    void requestMermaidPreview({ code, colorScheme }, controller.signal).then((result) => {
      if (result && !controller.signal.aborted) setPreview({ code, colorScheme, result })
    })
    return () => controller.abort()
  }, [code, colorScheme, streaming])

  if (streaming) return { kind: 'streaming' }
  return preview?.code === code && preview.colorScheme === colorScheme
    ? preview.result
    : { kind: 'loading' }
}
