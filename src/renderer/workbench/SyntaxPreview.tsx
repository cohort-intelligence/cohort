import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  fileSyntax,
  highlightEligibility,
  type HighlightNode,
  type HighlightResult,
} from './highlight'

function renderTokens(nodes: HighlightNode[]): ReactNode[] {
  return nodes.map((node, index) =>
    node.type === 'text' ? (
      node.value
    ) : (
      <span className={node.classes.join(' ')} key={index}>
        {renderTokens(node.children)}
      </span>
    ),
  )
}

export const SyntaxPreview = memo(function SyntaxPreview({
  path,
  content,
}: {
  path: string
  content: string
}) {
  const syntax = fileSyntax(path)
  const reason = useMemo(() => highlightEligibility(content), [content])
  const [result, setResult] = useState<{
    path: string
    content: string
    value: HighlightResult
  } | null>(null)
  const current = result?.path === path && result.content === content ? result.value : null
  useEffect(() => {
    if (!syntax || reason) return
    let active = true
    let worker: Worker
    const finish = (value: HighlightResult): void => {
      if (active) setResult({ path, content, value })
    }
    try {
      worker = new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' })
    } catch (error) {
      finish({
        nodes: null,
        error: `Syntax highlighting is unavailable: ${error instanceof Error ? error.message : String(error)}. Plain text is shown.`,
      })
      return
    }
    const timer = setTimeout(() => {
      worker.terminate()
      finish({
        nodes: null,
        error: 'Syntax highlighting timed out. The complete file is shown as plain text.',
      })
    }, 2_000)
    worker.onmessage = (event: MessageEvent<HighlightResult>) => {
      clearTimeout(timer)
      finish(event.data)
      worker.terminate()
    }
    worker.onerror = (event) => {
      event.preventDefault()
      clearTimeout(timer)
      finish({
        nodes: null,
        error: 'Syntax highlighting failed. The complete file is shown as plain text.',
      })
      worker.terminate()
    }
    worker.postMessage({ language: syntax.grammar, content })
    return () => {
      active = false
      clearTimeout(timer)
      worker.terminate()
    }
  }, [path, content, syntax?.grammar, reason])
  const lines = useMemo(
    () =>
      Array.from({ length: content.split('\n').length }, (_value, index) => String(index + 1)).join(
        '\n',
      ),
    [content],
  )
  const note =
    reason ??
    (!syntax
      ? 'Plain text: syntax highlighting is not available for this file type.'
      : current?.error)
  return (
    <>
      {note && (
        <p className="workbench-preview-note" role="status">
          {note}
        </p>
      )}
      <div className="workbench-code" data-highlighted={Boolean(current?.nodes)}>
        <pre className="workbench-line-numbers" aria-hidden="true">
          {lines}
        </pre>
        <pre className="workbench-source">
          <code>{current?.nodes ? renderTokens(current.nodes) : content}</code>
        </pre>
      </div>
    </>
  )
})
