import {
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import { Check, Copy } from 'lucide-react'
import { codeFenceSyntax, highlightEligibility, type HighlightNode } from '../workbench/highlight'
import { getCachedHighlight, requestHighlight } from '../workbench/highlight-client'
import { renderHighlightTokens } from '../workbench/highlight-tokens'
import {
  ensureCodeCopyHandler,
  registerCodeCopySource,
  unregisterCodeCopySource,
} from './code-copy'
import { useMermaidPreview, type MermaidPreview } from './useMermaidPreview'

const STREAMING_HIGHLIGHT_DELAY_MS = 120

export const MarkdownStreamingContext = createContext(false)

export function normalizeCodeBlockText(value: string): string {
  return value.replace(/\r?\n$/, '')
}

function textFromReactNode(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textFromReactNode).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textFromReactNode(node.props.children)
  return ''
}

export function extractCodeBlock(
  children: ReactNode,
): { language: string | undefined; code: string } | null {
  const child = Array.isArray(children) ? (children.length === 1 ? children[0] : null) : children
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return null
  if (child.type !== 'code') return null
  return {
    language: typeof child.props.className === 'string' ? child.props.className : undefined,
    code: normalizeCodeBlockText(textFromReactNode(child.props.children)),
  }
}

interface CodeBlockProps {
  language?: string
  code: string
  streaming: boolean
  mermaid?: MermaidPreview
}

export const CodeBlock = memo(function CodeBlock({
  language,
  code,
  streaming,
  mermaid,
}: CodeBlockProps) {
  const codeId = useId()
  const codeRef = useRef<HTMLElement | null>(null)
  const syntax = useMemo(() => codeFenceSyntax(language), [language])
  const grammar = syntax?.grammar ?? null
  const eligible = useMemo(
    () => Boolean(grammar && code.length > 0 && highlightEligibility(code) === null),
    [code, grammar],
  )
  const cached = useMemo(
    () => (eligible && grammar ? getCachedHighlight(grammar, code) : null),
    [code, eligible, grammar],
  )
  const [highlighted, setHighlighted] = useState<{
    grammar: string
    code: string
    nodes: HighlightNode[]
  } | null>(null)
  const [sourceSelected, setSourceSelected] = useState(false)
  const [failedDiagram, setFailedDiagram] = useState<string | null>(null)

  const diagram = mermaid?.kind === 'diagram' && mermaid.src !== failedDiagram ? mermaid : null
  const showDiagram = diagram !== null && !sourceSelected
  const previewMessage =
    mermaid?.kind === 'error'
      ? mermaid.message
      : mermaid?.kind === 'diagram' && !diagram
        ? 'Mermaid preview could not be displayed.'
        : null

  useEffect(() => {
    const element = codeRef.current
    if (!element) return
    ensureCodeCopyHandler(element.ownerDocument)
    registerCodeCopySource(element, code)
    return () => {
      unregisterCodeCopySource(element)
    }
  }, [code])

  useEffect(() => {
    if (!eligible || !grammar || cached) return
    const controller = new AbortController()
    const run = () => {
      void requestHighlight(grammar, code, controller.signal).then((result) => {
        if (!controller.signal.aborted && result?.nodes) {
          setHighlighted({ grammar, code, nodes: result.nodes })
        }
      })
    }
    if (!streaming) {
      run()
      return () => controller.abort()
    }
    const timer = setTimeout(run, STREAMING_HIGHLIGHT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [cached, code, eligible, grammar, streaming])

  const nodes =
    cached ??
    (highlighted && highlighted.grammar === grammar && highlighted.code === code
      ? highlighted.nodes
      : null)
  const label = mermaid ? 'Mermaid' : syntax?.label
  const copyLabel = mermaid ? 'Copy Mermaid source' : label ? `Copy ${label} code` : 'Copy code'

  const showHeader = Boolean(label || code.length > 0)

  return (
    <div
      className="markdown-code-block"
      data-language={mermaid ? 'mermaid' : (grammar ?? undefined)}
      data-highlighted={Boolean(nodes)}
    >
      {showHeader && (
        <div className="markdown-code-header">
          {label && <span className="markdown-code-language">{label}</span>}
          {mermaid && (
            <div className="markdown-mermaid-views" role="group" aria-label="Mermaid view">
              <button
                type="button"
                aria-pressed={showDiagram}
                disabled={!diagram}
                onClick={() => setSourceSelected(false)}
              >
                Diagram
              </button>
              <button
                type="button"
                aria-pressed={!showDiagram}
                onClick={() => setSourceSelected(true)}
              >
                Source
              </button>
            </div>
          )}
          {code.length > 0 && (
            <span className="markdown-code-copy">
              <span className="markdown-code-copy-status" role="status" />
              <button
                type="button"
                className="icon-button markdown-code-copy-button"
                aria-label={copyLabel}
                title={copyLabel}
                {...({ command: '--copy', commandfor: codeId } as Record<string, string>)}
              >
                <Copy
                  className="markdown-code-copy-icon markdown-code-copy-icon-idle"
                  size={13}
                  aria-hidden="true"
                />
                <Check
                  className="markdown-code-copy-icon markdown-code-copy-icon-done"
                  size={13}
                  aria-hidden="true"
                />
              </button>
            </span>
          )}
        </div>
      )}
      {previewMessage ? (
        <div className="markdown-mermaid-status" role="status" data-error>
          {previewMessage} Showing source.
        </div>
      ) : mermaid?.kind === 'loading' ? (
        <div className="markdown-mermaid-status" role="status">
          Rendering diagram...
        </div>
      ) : null}
      {diagram && (
        <div className="markdown-mermaid-diagram" hidden={!showDiagram}>
          <img
            src={diagram.src}
            alt="Mermaid diagram"
            width={diagram.width}
            height={diagram.height}
            onError={() => setFailedDiagram(diagram.src)}
          />
        </div>
      )}
      <pre
        className="markdown-code-pre"
        tabIndex={0}
        hidden={showDiagram}
        onFocus={mermaid ? () => setSourceSelected(true) : undefined}
      >
        <code id={codeId} ref={codeRef} className="markdown-code-source">
          {nodes ? renderHighlightTokens(nodes) : code}
        </code>
      </pre>
    </div>
  )
})

function MermaidCodeBlock({ code, streaming }: Pick<CodeBlockProps, 'code' | 'streaming'>) {
  const preview = useMermaidPreview(code, streaming)
  return <CodeBlock code={code} streaming={streaming} mermaid={preview} />
}

export function MarkdownCodePre({ children, ...rest }: ComponentPropsWithoutRef<'pre'>) {
  const streaming = useContext(MarkdownStreamingContext)
  const block = extractCodeBlock(children)
  if (!block) return <pre {...rest}>{children}</pre>
  if (block.language?.toLowerCase() === 'language-mermaid')
    return <MermaidCodeBlock code={block.code} streaming={streaming} />
  return <CodeBlock language={block.language} code={block.code} streaming={streaming} />
}
