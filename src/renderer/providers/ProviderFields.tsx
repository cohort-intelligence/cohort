import { createElement, useId } from 'react'
import { ChevronDown, Plug } from 'lucide-react'
import {
  isNativeAccountProvider,
  MODEL_PROVIDER,
  nativeModelProviderKindSchema,
  NATIVE_MODEL_PROVIDER,
  type ModelProvider,
} from '../../shared/model-provider'
import {
  isModelConnected,
  providerModelConnection,
  type ModelAccountStatus,
} from '../../shared/model-connections'
import { ErrorNotice } from '../components/ErrorNotice'
import { providerLabel } from '../../shared/provider-runtime'
import { useProviderModels, useProviderProfiles } from './ProviderContext'
import { ProviderLogo } from './ProviderLogo'

export function ProviderFields({
  value,
  change,
  status,
  compact = false,
}: {
  value: ModelProvider
  change(provider: ModelProvider): void
  status?: ModelAccountStatus
  compact?: boolean
}) {
  const profiles = useProviderProfiles()
  const { connections, manage } = useProviderModels()
  const id = useId()
  const selected = value.type === MODEL_PROVIDER.profile ? `profile:${value.id}` : value.type
  const modelConnection = providerModelConnection(value, profiles, connections)
  const current = modelConnection ?? status
  const isConnected = current && isModelConnected(current)
  const showAccount = compact && isNativeAccountProvider(value)
  const connecting = showAccount && (modelConnection?.signingIn || current?.status === 'connecting')
  const failed =
    showAccount && !connecting && (current?.status === 'error' || Boolean(current?.error))
  return (
    <div className="field">
      <div className="field-label-row">
        <label htmlFor={id}>Provider</label>
        {!compact && isConnected !== undefined && (
          <span
            className={`provider-status-pill ${isConnected ? 'connected' : ''}`}
            aria-hidden="true"
          >
            <span className="provider-status-dot" />
            {isConnected ? 'Connected' : 'Not connected'}
          </span>
        )}
      </div>
      <select
        id={id}
        name="provider"
        className="cohort-select"
        value={selected}
        onChange={(event) => {
          const option = event.target.value
          if (option.startsWith('profile:'))
            change({ type: MODEL_PROVIDER.profile, id: option.slice(8) })
          else change({ type: nativeModelProviderKindSchema.parse(option) })
        }}
      >
        <button type="button" className="cohort-select-trigger">
          {createElement('selectedcontent', { className: 'cohort-select-value' })}
          <ChevronDown size={13} className="cohort-select-chevron" aria-hidden="true" />
        </button>
        <optgroup label="Official accounts">
          {Object.values(NATIVE_MODEL_PROVIDER).map((type) => (
            <option key={type} value={type}>
              <ProviderLogo provider={type} size={16} />
              <span>{providerLabel({ type })} account</span>
            </option>
          ))}
        </optgroup>
        {profiles.length > 0 && (
          <optgroup label="Custom connections">
            {profiles.map((profile) => (
              <option key={profile.id} value={`profile:${profile.id}`}>
                <Plug size={14} className="provider-option-icon" aria-hidden="true" />
                <span>{profile.name}</span>
              </option>
            ))}
          </optgroup>
        )}
        {value.type === MODEL_PROVIDER.profile && !profiles.some(({ id }) => id === value.id) && (
          <option value={selected}>
            <Plug size={14} className="provider-option-icon" aria-hidden="true" />
            <span>Unavailable connection ({value.id})</span>
          </option>
        )}
      </select>
      {connecting && (
        <span className="muted capability-note" role="status">
          Connecting…
        </span>
      )}
      {showAccount && !connecting && (!isConnected || failed) && (
        <button
          type="button"
          className="text-link capability-note provider-connect"
          data-popover-return="connect-provider"
          aria-description={providerLabel(value)}
          onClick={(event) => manage(event.currentTarget)}
        >
          Connect to load models
        </button>
      )}
      {failed && (
        <ErrorNotice message={current?.error || 'Connection failed. Try signing in again.'} />
      )}
    </div>
  )
}
