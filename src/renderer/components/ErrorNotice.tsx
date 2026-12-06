import { summarizeError } from '../../shared/error-summary'

interface Props {
  message: string
  /** Text shown ahead of the summary, such as the kind of failure. */
  label?: string
  className?: string
}

/** An inline error that keeps a long or structured failure behind expandable details. */
export function ErrorNotice({ message, label, className }: Props) {
  const { summary, detail } = summarizeError(message)
  const classes = className ? `error ${className}` : 'error'
  if (!detail)
    return (
      <p className={classes} role="alert">
        {label}
        {summary}
      </p>
    )
  return (
    <div className={`${classes} error-notice`} role="alert">
      <span>
        {label}
        {summary}
      </span>
      <details className="error-details">
        <summary>Error details</summary>
        <pre>{detail}</pre>
      </details>
    </div>
  )
}
