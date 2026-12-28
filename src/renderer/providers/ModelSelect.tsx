import { createElement, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, RefreshCw } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import {
  isNativeAccountProvider,
  modelProviderSchema,
  type ModelProvider,
} from '../../shared/model-provider'
import { catalogModel, providerModelConnection } from '../../shared/model-connections'
import { providerLabel } from '../../shared/provider-runtime'
import { useProviderModels, useProviderProfiles } from './ProviderContext'
import { resolveProvider, safeProviderError } from './provider-settings'

interface Props {
  provider: ModelProvider
  connection: WorkspaceSnapshot['connection']
  value: string | null
  label: string
  emptyLabel: string
  accountInProvider?: boolean
  allowEmpty?: boolean
  required?: boolean
  change(model: string | null): void
}

export function ModelSelect({
  provider,
  connection,
  value,
  label,
  emptyLabel,
  accountInProvider = false,
  allowEmpty = true,
  required = false,
  change,
}: Props) {
  const profiles = useProviderProfiles()
  const { connections, refresh, manage } = useProviderModels()
  const id = useId()
  const feedbackId = useId()
  const attempted = useRef<string | null>(null)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const [userInvalid, setUserInvalid] = useState<string | null>(null)
  const direct = resolveProvider(provider, profiles)
  const native = direct && isNativeAccountProvider(direct)
  const discovered = providerModelConnection(provider, profiles, connections)
  const source = discovered ?? (direct?.type === 'copilot' ? connection : undefined)
  const models = source?.models ?? []
  const selected = catalogModel(models, value)
  const key = JSON.stringify([provider, direct])
  const valid = Boolean(direct) && modelProviderSchema.safeParse(provider).success
  const loading =
    refreshing === key ||
    source?.status === 'connecting' ||
    (valid && !native && !source && failure?.key !== key)

  useEffect(() => {
    setFailure(null)
  }, [key])

  useEffect(() => {
    if (!valid || source?.status === 'connecting') return
    if (discovered && (!native || source?.status !== 'disconnected')) return
    if (native && attempted.current === key) return
    let current = true
    attempted.current = key
    void refresh(provider).catch((error: unknown) => {
      if (current) setFailure({ key, message: safeProviderError(error) })
    })
    return () => {
      current = false
    }
  }, [key, valid, native, discovered?.status, source?.status, refresh])

  const error =
    (failure?.key === key ? failure.message : null) ??
    source?.modelsError ??
    (accountInProvider ? null : source?.error) ??
    (!direct
      ? 'Choose an available Provider.'
      : source?.status === 'ready' && !models.length
        ? 'This connection did not return any models.'
        : value && models.length && !selected
          ? 'This model is no longer available. Choose a model from the list.'
          : null)
  const needsAccount = accountInProvider && native && !source?.authenticated
  const showConnect = !accountInProvider && native && !source?.authenticated && !loading
  const message = loading
    ? 'Loading models...'
    : (error ??
      (showConnect
        ? `Connect ${providerLabel(direct)} to load models.`
        : !source && !accountInProvider
          ? 'Load this Provider model catalogue.'
          : null))

  const refreshModels = () => {
    setFailure(null)
    setRefreshing(key)
    void refresh(provider)
      .catch((error: unknown) => setFailure({ key, message: safeProviderError(error) }))
      .finally(() => setRefreshing((current) => (current === key ? null : current)))
  }

  return (
    <div className="model-select-field">
      <div className="field">
        <div className="field-label-row">
          <label htmlFor={id}>{label}</label>
          {valid && !error && (
            <button
              type="button"
              className="icon-button model-refresh-button"
              aria-label="Refresh models"
              title="Refresh"
              disabled={loading}
              onClick={refreshModels}
            >
              <RefreshCw size={12} aria-hidden="true" />
            </button>
          )}
        </div>
        <select
          key={key}
          id={id}
          name="model"
          className="cohort-select"
          value={needsAccount ? '' : (value ?? '')}
          required={required}
          disabled={!direct || needsAccount || loading || !models.length}
          aria-busy={loading}
          aria-invalid={
            (value && models.length && !selected) || (userInvalid === key && required && !value)
              ? true
              : undefined
          }
          aria-describedby={message ? feedbackId : undefined}
          onInvalid={() => setUserInvalid(key)}
          onBlur={(event) =>
            setUserInvalid(event.currentTarget.matches(':user-invalid') ? key : null)
          }
          onChange={(event) => {
            setUserInvalid(null)
            change(event.target.value || null)
          }}
        >
          <button type="button" className="cohort-select-trigger">
            {createElement('selectedcontent', { className: 'cohort-select-value' })}
            <ChevronDown size={13} className="cohort-select-chevron" aria-hidden="true" />
          </button>
          {(allowEmpty || needsAccount || loading || !value) && (
            <option value="" disabled={required || !allowEmpty}>
              {loading ? 'Loading models...' : needsAccount ? 'Choose a model' : emptyLabel}
            </option>
          )}
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
              {model.isDefault ? ' (default)' : ''}
            </option>
          ))}
          {value && !models.some((model) => model.id === value) && (
            <option value={value} disabled={!selected}>
              {selected?.name ?? `${value} (unavailable)`}
            </option>
          )}
        </select>
      </div>
      {message && (
        <p
          id={feedbackId}
          className={error ? 'warning capability-note' : 'muted capability-note'}
          role={error ? 'alert' : 'status'}
        >
          {message}
        </p>
      )}
      {(showConnect || Boolean(error)) && (
        <div className="actions model-catalog-actions">
          {showConnect && (
            <button
              type="button"
              className="text-link"
              onClick={(event) => manage(event.currentTarget)}
            >
              Connect Provider
            </button>
          )}
          {error && (
            <button
              type="button"
              className="text-link"
              disabled={!valid || loading}
              onClick={refreshModels}
            >
              Retry models
            </button>
          )}
        </div>
      )}
    </div>
  )
}
