import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  extractCodeBlock,
  normalizeCodeBlockText,
} from '../../../src/renderer/conversation/CodeBlock'
import {
  copyCodeTarget,
  registerCodeCopySource,
  unregisterCodeCopySource,
} from '../../../src/renderer/conversation/code-copy'
import {
  createHighlightClient,
  type HighlightWorkerLike,
} from '../../../src/renderer/workbench/highlight-client'
import type {
  HighlightWorkerRequest,
  HighlightWorkerResponse,
} from '../../../src/renderer/workbench/highlight'

afterEach(() => {
  vi.useRealTimers()
})

function createMockWorker() {
  const requests: HighlightWorkerRequest[] = []
  let terminated = false
  const worker: HighlightWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      requests.push(message)
    },
    terminate() {
      terminated = true
    },
  }
  return {
    worker,
    requests,
    isTerminated: () => terminated,
    reply(response: HighlightWorkerResponse) {
      worker.onmessage?.({ data: response } as MessageEvent<HighlightWorkerResponse>)
    },
    fail() {
      worker.onerror?.({ preventDefault() {} } as ErrorEvent)
    },
  }
}

describe('conversation code block helpers', () => {
  it('strips at most one trailing newline while preserving leading indentation and blank lines', () => {
    expect(normalizeCodeBlockText('  const x = 1\n')).toBe('  const x = 1')
    expect(normalizeCodeBlockText('line 1\r\n\r\nline 2\r\n')).toBe('line 1\r\n\r\nline 2')
    expect(normalizeCodeBlockText('no newline')).toBe('no newline')
    expect(normalizeCodeBlockText('\n')).toBe('')
  })

  it('extracts fenced and unlabeled code elements and ignores non-code pre children', () => {
    expect(
      extractCodeBlock(createElement('code', { className: 'language-ts' }, 'const a = 1\n')),
    ).toEqual({
      language: 'language-ts',
      code: 'const a = 1',
    })
    expect(extractCodeBlock(createElement('code', null, 'plain\n'))).toEqual({
      language: undefined,
      code: 'plain',
    })
    expect(extractCodeBlock(createElement('div', null, 'not code'))).toBeNull()
  })
})

describe('shared syntax highlight client', () => {
  it('reuses one lazy worker, serves cached results synchronously and skips aborted queued jobs', async () => {
    const workers: ReturnType<typeof createMockWorker>[] = []
    const client = createHighlightClient({
      createWorker: () => {
        const mock = createMockWorker()
        workers.push(mock)
        return mock.worker
      },
      idleMs: 0,
    })

    const first = client.request('typescript', 'const a = 1')
    const abortController = new AbortController()
    const skipped = client.request('python', 'x = 2', abortController.signal)
    const third = client.request('go', 'var y = 3')

    abortController.abort()
    expect(await skipped).toBeNull()

    expect(workers).toHaveLength(1)
    expect(workers[0]!.requests).toHaveLength(1)
    expect(workers[0]!.requests[0]).toMatchObject({
      language: 'typescript',
      content: 'const a = 1',
    })

    const tsNodes = [
      {
        type: 'token' as const,
        classes: ['hljs-keyword'],
        children: [{ type: 'text' as const, value: 'const' }],
      },
    ]
    workers[0]!.reply({ id: workers[0]!.requests[0]!.id, nodes: tsNodes, error: null })
    expect(await first).toEqual({ nodes: tsNodes, error: null })
    expect(client.getCached('typescript', 'const a = 1')).toEqual(tsNodes)

    // The aborted python job must never reach the worker; go runs next on the same worker.
    expect(workers[0]!.requests).toHaveLength(2)
    expect(workers[0]!.requests[1]).toMatchObject({ language: 'go', content: 'var y = 3' })

    const goNodes = [{ type: 'text' as const, value: 'var y = 3' }]
    workers[0]!.reply({ id: workers[0]!.requests[1]!.id, nodes: goNodes, error: null })
    expect(await third).toEqual({ nodes: goNodes, error: null })
    expect(workers).toHaveLength(1)

    // Cached request resolves immediately without posting again.
    expect(await client.request('typescript', 'const a = 1')).toEqual({
      nodes: tsNodes,
      error: null,
    })
    expect(workers[0]!.requests).toHaveLength(2)
    client.dispose()
  })

  it('recovers from worker timeout by terminating the wedged worker and continuing the queue', async () => {
    vi.useFakeTimers()
    const workers: ReturnType<typeof createMockWorker>[] = []
    const client = createHighlightClient({
      createWorker: () => {
        const mock = createMockWorker()
        workers.push(mock)
        return mock.worker
      },
      timeoutMs: 500,
      idleMs: 0,
    })

    const slow = client.request('typescript', 'slow()')
    const next = client.request('python', 'fast()')
    expect(workers).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(500)
    expect(workers[0]!.isTerminated()).toBe(true)
    expect(await slow).toEqual({
      nodes: null,
      error: 'Syntax highlighting timed out. Plain text is shown.',
    })

    expect(workers).toHaveLength(2)
    expect(workers[1]!.requests[0]).toMatchObject({ language: 'python', content: 'fast()' })
    const pyNodes = [{ type: 'text' as const, value: 'fast()' }]
    workers[1]!.reply({ id: workers[1]!.requests[0]!.id, nodes: pyNodes, error: null })
    expect(await next).toEqual({ nodes: pyNodes, error: null })
    client.dispose()
  })
})

describe('conversation code copy controller', () => {
  function createFakeCopyElements(copyImpl: (value: string) => Promise<void>) {
    const attrs = new Map<string, string>()
    const status = { textContent: '' }
    const view = {
      cohort: { copy: copyImpl },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    } as unknown as Window
    const button = {
      ownerDocument: { defaultView: view },
      parentElement: {
        querySelector: () => status,
      },
      offsetWidth: 0,
      setAttribute(name: string, value: string) {
        attrs.set(name, value)
      },
      removeAttribute(name: string) {
        attrs.delete(name)
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null
      },
    } as unknown as HTMLButtonElement
    const target = { textContent: 'fallback' } as unknown as HTMLElement
    return { button, target, status, attrs }
  }

  it('copies registered raw text, announces success, varies repeated announcements and clears', async () => {
    vi.useFakeTimers()
    const copied: string[] = []
    const { button, target, status, attrs } = createFakeCopyElements(async (value) => {
      copied.push(value)
    })
    registerCodeCopySource(target, '  const a = 1\n  const b = 2')

    await copyCodeTarget(button, target)
    expect(copied).toEqual(['  const a = 1\n  const b = 2'])
    expect(attrs.has('data-copied')).toBe(true)
    expect(attrs.has('data-failed')).toBe(false)
    const firstAnnouncement = status.textContent
    expect(firstAnnouncement.trim()).toBe('Copied')

    // Second click before timeout resets timer and differs by NBSP so VoiceOver re-announces.
    await copyCodeTarget(button, target)
    expect(status.textContent.trim()).toBe('Copied')
    expect(status.textContent).not.toBe(firstAnnouncement)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(attrs.has('data-copied')).toBe(false)
    expect(status.textContent).toBe('')
    unregisterCodeCopySource(target)
  })

  it('reports copy failure without blocking a retry', async () => {
    vi.useFakeTimers()
    let shouldFail = true
    const { button, target, status, attrs } = createFakeCopyElements(async () => {
      if (shouldFail) throw new Error('denied')
    })
    registerCodeCopySource(target, 'echo hi')

    await copyCodeTarget(button, target)
    expect(attrs.has('data-failed')).toBe(true)
    expect(status.textContent.trim()).toBe('Copy failed')

    shouldFail = false
    await copyCodeTarget(button, target)
    expect(attrs.has('data-failed')).toBe(false)
    expect(attrs.has('data-copied')).toBe(true)
    expect(status.textContent.trim()).toBe('Copied')
    unregisterCodeCopySource(target)
  })
})
