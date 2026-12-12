import {
  highlightEligibility,
  type HighlightNode,
  type HighlightResult,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
} from './highlight'

export interface HighlightWorkerLike {
  onmessage: ((event: MessageEvent<HighlightWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: HighlightWorkerRequest): void
  terminate(): void
}

export interface HighlightClientOptions {
  createWorker?: () => HighlightWorkerLike
  timeoutMs?: number
  idleMs?: number
  maxCacheEntries?: number
  maxCachedChars?: number
}

interface PendingJob {
  id: number
  language: string
  content: string
  signal?: AbortSignal
  onAbort?: () => void
  resolve(result: HighlightResult | null): void
}

const DEFAULT_TIMEOUT_MS = 2_000
const DEFAULT_IDLE_MS = 30_000
const DEFAULT_MAX_CACHE_ENTRIES = 128
const DEFAULT_MAX_CACHED_CHARS = 64 * 1024

function cacheKey(language: string, content: string): string {
  return `${language}\0${content}`
}

export function createHighlightClient(options: HighlightClientOptions = {}) {
  const createWorker =
    options.createWorker ??
    (() => new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' }))
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES
  const maxCachedChars = options.maxCachedChars ?? DEFAULT_MAX_CACHED_CHARS

  const cache = new Map<string, HighlightNode[]>()
  const queue: PendingJob[] = []
  let worker: HighlightWorkerLike | null = null
  let active: PendingJob | null = null
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let nextId = 1

  const clearTimeoutTimer = (): void => {
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
  }

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const disposeWorker = (): void => {
    clearTimeoutTimer()
    clearIdleTimer()
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    worker = null
  }

  const detachAbort = (job: PendingJob): void => {
    if (job.signal && job.onAbort) job.signal.removeEventListener('abort', job.onAbort)
  }

  const remember = (language: string, content: string, nodes: HighlightNode[]): void => {
    if (content.length > maxCachedChars) return
    const key = cacheKey(language, content)
    if (cache.has(key)) cache.delete(key)
    cache.set(key, nodes)
    if (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }

  const getCached = (language: string, content: string): HighlightNode[] | null => {
    const key = cacheKey(language, content)
    const nodes = cache.get(key)
    if (!nodes) return null
    cache.delete(key)
    cache.set(key, nodes)
    return nodes
  }

  const scheduleIdleCleanup = (): void => {
    clearIdleTimer()
    if (!worker || active || queue.length > 0 || idleMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (!active && queue.length === 0) disposeWorker()
    }, idleMs)
  }

  const finishActive = (result: HighlightResult): void => {
    clearTimeoutTimer()
    const job = active
    active = null
    if (job) {
      detachAbort(job)
      if (result.nodes) remember(job.language, job.content, result.nodes)
      job.resolve(job.signal?.aborted ? null : result)
    }
    pump()
  }

  const ensureWorker = (): HighlightWorkerLike => {
    if (worker) return worker
    const created = createWorker()
    created.onmessage = (event: MessageEvent<HighlightWorkerResponse>) => {
      const job = active
      if (!job) return
      if (event.data.id !== undefined && event.data.id !== job.id) return
      finishActive({ nodes: event.data.nodes, error: event.data.error } as HighlightResult)
    }
    created.onerror = (event: ErrorEvent) => {
      event.preventDefault?.()
      disposeWorker()
      finishActive({
        nodes: null,
        error: 'Syntax highlighting failed. Plain text is shown.',
      })
    }
    worker = created
    return created
  }

  const pump = (): void => {
    if (active) return
    while (queue.length > 0) {
      const job = queue.shift()!
      if (job.signal?.aborted) {
        detachAbort(job)
        job.resolve(null)
        continue
      }
      const cached = getCached(job.language, job.content)
      if (cached) {
        detachAbort(job)
        job.resolve({ nodes: cached, error: null })
        continue
      }
      clearIdleTimer()
      let currentWorker: HighlightWorkerLike
      try {
        currentWorker = ensureWorker()
      } catch (error) {
        detachAbort(job)
        job.resolve({
          nodes: null,
          error: `Syntax highlighting is unavailable: ${error instanceof Error ? error.message : String(error)}. Plain text is shown.`,
        })
        continue
      }
      active = job
      timeoutTimer = setTimeout(() => {
        if (active !== job) return
        disposeWorker()
        finishActive({
          nodes: null,
          error: 'Syntax highlighting timed out. Plain text is shown.',
        })
      }, timeoutMs)
      try {
        currentWorker.postMessage({
          id: job.id,
          language: job.language,
          content: job.content,
        })
      } catch (error) {
        disposeWorker()
        finishActive({
          nodes: null,
          error: `Syntax highlighting failed: ${error instanceof Error ? error.message : String(error)}. Plain text is shown.`,
        })
      }
      return
    }
    scheduleIdleCleanup()
  }

  const request = (
    language: string,
    content: string,
    signal?: AbortSignal,
  ): Promise<HighlightResult | null> => {
    if (signal?.aborted) return Promise.resolve(null)
    const cached = getCached(language, content)
    if (cached) return Promise.resolve({ nodes: cached, error: null })
    const reason = highlightEligibility(content)
    if (reason) return Promise.resolve({ nodes: null, error: reason })
    return new Promise((resolve) => {
      const job: PendingJob = { id: nextId++, language, content, signal, resolve }
      if (signal) {
        const onAbort = () => {
          const index = queue.indexOf(job)
          if (index === -1) return
          queue.splice(index, 1)
          detachAbort(job)
          resolve(null)
        }
        job.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      queue.push(job)
      pump()
    })
  }

  const dispose = (): void => {
    disposeWorker()
    if (active) {
      const job = active
      active = null
      detachAbort(job)
      job.resolve(null)
    }
    while (queue.length > 0) {
      const job = queue.shift()!
      detachAbort(job)
      job.resolve(null)
    }
    cache.clear()
  }

  return { getCached, request, dispose }
}

const defaultHighlightClient = createHighlightClient()

export function getCachedHighlight(language: string, content: string): HighlightNode[] | null {
  return defaultHighlightClient.getCached(language, content)
}

export function requestHighlight(
  language: string,
  content: string,
  signal?: AbortSignal,
): Promise<HighlightResult | null> {
  return defaultHighlightClient.request(language, content, signal)
}
