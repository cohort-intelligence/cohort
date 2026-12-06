import type { ReactNode } from 'react'
import { isModelConnected, type ModelConnection } from '../../shared/model-connections'
import { CONNECTION_STATUS } from '../../shared/runtime-values'
import { ErrorNotice } from '../components/ErrorNotice'

function connectionText(connection: ModelConnection | undefined): string {
  if (!connection) return 'Not checked'
  if (connection.signingIn) return 'Waiting for browser sign-in'
  if (connection.status === CONNECTION_STATUS.connecting) return 'Checking...'
  if (connection.status === CONNECTION_STATUS.error || connection.error) return 'Connection failed'
  return isModelConnected(connection) ? 'Connected' : 'Not connected'
}

export function ProviderConnectionRow({
  name,
  logo,
  detail,
  connection,
  activity,
  failure,
  actions,
  children,
}: {
  name: string
  logo?: ReactNode
  detail?: string
  connection?: ModelConnection
  activity?: string
  failure?: string
  actions: ReactNode
  children?: ReactNode
}) {
  const connected =
    !activity && !failure && connection !== undefined && isModelConnected(connection)
  const errors = activity
    ? []
    : [...new Set([connection?.error ?? failure, connection?.modelsError])].filter(
        (error): error is string => Boolean(error),
      )
  return (
    <div className="provider-row">
      <div className="provider-row-identity">
        {logo}
        <div className="provider-row-label">
          <strong>{name}</strong>
          {detail && <small>{detail}</small>}
        </div>
      </div>
      <span className="provider-row-status" role="status">
        <span className="model-connection-dot" data-connected={connected} aria-hidden="true" />
        {activity ?? (failure && !connection?.error ? 'Check failed' : connectionText(connection))}
      </span>
      <div className="provider-row-actions">{actions}</div>
      {errors.map((error) => (
        <ErrorNotice className="provider-row-error" message={error} key={error} />
      ))}
      {children}
    </div>
  )
}
