import { X } from 'lucide-react'
import { summarizeError } from '../../shared/error-summary'

interface Props {
  message: string
  connection?: boolean
  retry?(): void
  retrying?: boolean
  dismiss?(): void
}

export function ErrorBanner({ message, connection, retry, retrying, dismiss }: Props) {
  const { summary, detail } = summarizeError(
    message,
    connection ? { fallback: 'Copilot could not connect. Open the error details and retry.' } : {},
  )
  return (
    <div className="error-banner" role="alert">
      <div className="error-content">
        <span>{summary.replace(/\s+/g, ' ').trim()}</span>
        {detail && (
          <details className="error-details">
            <summary>Error details</summary>
            <pre>{detail}</pre>
          </details>
        )}
      </div>
      {retry && (
        <button disabled={retrying} onClick={retry}>
          {retrying ? 'Retrying...' : 'Retry Copilot connection'}
        </button>
      )}
      {dismiss && (
        <button className="icon-button" aria-label="Dismiss error" onClick={dismiss}>
          <X size={15} />
        </button>
      )}
    </div>
  )
}
