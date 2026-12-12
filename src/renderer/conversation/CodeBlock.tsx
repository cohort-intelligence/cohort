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
}

export const CodeBlock = memo(function CodeBlock({ language, code, streaming }: CodeBlockProps) {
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
  const copyLabel = syntax?.label ? `Copy ${syntax.label} code` : 'Copy code'

  const showHeader = Boolean(syntax?.label || code.length > 0)

  return (
    <div
      className="markdown-code-block"
      data-language={grammar ?? undefined}
      data-highlighted={Boolean(nodes)}
    >
      {showHeader && (
        <div className="markdown-code-header">
          {syntax?.label && <span className="markdown-code-language">{syntax.label}</span>}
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
      <pre className="markdown-code-pre" tabIndex={0}>
        <code id={codeId} ref={codeRef} className="markdown-code-source">
          {nodes ? renderHighlightTokens(nodes) : code}
        </code>
      </pre>
    </div>
  )
})

export function MarkdownCodePre({ children, ...rest }: ComponentPropsWithoutRef<'pre'>) {
  const streaming = useContext(MarkdownStreamingContext)
  const block = extractCodeBlock(children)
  if (!block) return <pre {...rest}>{children}</pre>
  return <CodeBlock language={block.language} code={block.code} streaming={streaming} />
}
