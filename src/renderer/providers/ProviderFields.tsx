import { createElement, useId } from 'react'
import { ChevronDown, Plug } from 'lucide-react'
import {
  MODEL_PROVIDER,
  nativeModelProviderKindSchema,
  NATIVE_MODEL_PROVIDER,
  type ModelProvider,
} from '../../shared/model-provider'
import { providerModelConnection } from '../../shared/model-connections'
import { providerLabel } from '../../shared/provider-runtime'
import { useProviderModels, useProviderProfiles } from './ProviderContext'
import { ProviderLogo } from './ProviderLogo'

export function ProviderFields({
  value,
  change,
  connected,
}: {
  value: ModelProvider
  change(provider: ModelProvider): void
  connected?: boolean
}) {
  const profiles = useProviderProfiles()
  const { connections } = useProviderModels()
  const id = useId()
  const selected = value.type === MODEL_PROVIDER.profile ? `profile:${value.id}` : value.type
  const modelConnection = providerModelConnection(value, profiles, connections)
  const isConnected =
    connected ??
    (modelConnection
      ? modelConnection.status === 'ready' && modelConnection.authenticated
      : undefined)
  return (
    <div className="field">
      <div className="field-label-row">
        <label htmlFor={id}>Provider</label>
        {isConnected !== undefined && (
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
    </div>
  )
}
