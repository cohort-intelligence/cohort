import type { ColorScheme } from '../../shared/settings'

export interface MermaidRequest {
  code: string
  colorScheme: ColorScheme
}

export type MermaidResult =
  | { kind: 'diagram'; src: string; width: number; height: number }
  | { kind: 'error'; message: string }

const MAX_SOURCE_CHARS = 16_000
const MAX_PENDING = 24
const RENDER_TIMEOUT_MS = 5_000
const WORKER_IDLE_MS = 30_000

let worker: Worker | undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined
let pending = 0
let tail = Promise.resolve()

function stopWorker(): void {
  worker?.terminate()
  worker = undefined
}

function renderInWorker(
  request: MermaidRequest,
  signal: AbortSignal,
): Promise<MermaidResult | null> {
  const active = (worker ??= new Worker(new URL('./mermaid.worker.ts', import.meta.url), {
    type: 'module',
  }))
  return new Promise((resolve) => {
    const finish = (result: MermaidResult | null, reset = false): void => {
      clearTimeout(timer)
      active.onmessage = null
      active.onmessageerror = null
      active.onerror = null
      signal.removeEventListener('abort', abort)
      if (reset) stopWorker()
      resolve(result)
    }
    const abort = () => finish(null, true)
    const fail = () => finish({ kind: 'error', message: 'Mermaid preview failed to load.' }, true)
    const timer = setTimeout(
      () => finish({ kind: 'error', message: 'Mermaid preview timed out.' }, true),
      RENDER_TIMEOUT_MS,
    )
    active.onmessage = (event: MessageEvent<MermaidResult>) => finish(event.data)
    active.onmessageerror = fail
    active.onerror = (event) => {
      event.preventDefault()
      fail()
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      active.postMessage(request)
    } catch {
      fail()
    }
  })
}

export async function requestMermaidPreview(
  request: MermaidRequest,
  signal: AbortSignal,
): Promise<MermaidResult | null> {
  if (signal.aborted) return null
  if (request.code.length > MAX_SOURCE_CHARS)
    return { kind: 'error', message: 'Mermaid preview is limited to 16,000 characters.' }
  if (!request.code.trim()) return { kind: 'error', message: 'The Mermaid block is empty.' }
  if (pending >= MAX_PENDING)
    return { kind: 'error', message: 'Too many Mermaid diagrams to preview at once.' }

  clearTimeout(idleTimer)
  pending++
  const result = tail.then(async () => {
    if (signal.aborted) return null
    try {
      return await renderInWorker(request, signal)
    } catch {
      return { kind: 'error', message: 'Mermaid preview could not start.' } satisfies MermaidResult
    }
  })
  tail = result.then(() => {
    if (--pending === 0 && worker) idleTimer = setTimeout(stopWorker, WORKER_IDLE_MS)
  })
  return result
}
