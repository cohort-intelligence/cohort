import type { CSSProperties } from 'react'
import type { DiffLine } from './unified-diff'
import './diff-review.css'

export function DiffLines({ lines, label }: { lines: DiffLine[]; label: string }) {
  const digits = lines.reduce(
    (width, line) =>
      Math.max(width, String(line.oldLine ?? '').length, String(line.newLine ?? '').length),
    3,
  )
  return (
    <pre
      className="code-preview evidence-code-scroll diff structured-diff-lines"
      style={{ '--diff-gutter-width': `${digits + 2}ch` } as CSSProperties}
      tabIndex={0}
      role="region"
      aria-label={label}
    >
      <div className="diff-position-heading" aria-hidden="true">
        <span className="line-number diff-old-line">Old</span>
        <span className="line-number diff-new-line">New</span>
        <code>Source lines</code>
      </div>
      {lines.map((line, index) => (
        <div
          className={`diff-row ${line.kind}`}
          key={index}
          data-old-line={line.oldLine ?? undefined}
          data-new-line={line.newLine ?? undefined}
        >
          <span
            className="line-number diff-old-line"
            aria-label={
              line.oldLine === null
                ? 'Old source line unavailable'
                : `Old source line ${line.oldLine}`
            }
          >
            {line.oldLine ?? '—'}
          </span>
          <span
            className="line-number diff-new-line"
            aria-label={
              line.newLine === null
                ? 'New source line unavailable'
                : `New source line ${line.newLine}`
            }
          >
            {line.newLine ?? '—'}
          </span>
          <code>{line.text || ' '}</code>
        </div>
      ))}
    </pre>
  )
}
