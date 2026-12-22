import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import {
  ANTHROPIC_AUTH_ENV,
  providerCredentialName,
  type CustomModelProvider,
  type ProviderProfile,
} from '../../shared/model-provider'
import { providerProfileInputSchema } from '../../shared/provider-profiles'
import { VendorLogo } from './ProviderLogo'
import {
  customHarnesses,
  environmentVariablesForPreset,
  harnessEnvironmentShorthands,
  harnessForProvider,
  isCustomHarnessId,
  presetsForHarness,
  providerPresets,
  type ProviderPreset,
  type ProviderPresetId,
} from './provider-presets'
import { safeProviderError } from './provider-settings'
import './providers.css'

type Variable = { id: string; name: string; value: string; saved: boolean; removed?: boolean }
function variable(name = '', saved = false, value = ''): Variable {
  return { id: crypto.randomUUID(), name, saved, value }
}

export function ProviderConnectionEditor({
  profile,
  saved,
  cancel,
  busyChanged,
  visible,
  updateSnapshot,
}: {
  profile?: ProviderProfile
  saved(): void
  cancel(): void
  busyChanged(busy: boolean): void
  visible: boolean
  updateSnapshot(snapshot: WorkspaceSnapshot): void
}) {
  const id = useId()
  const first = useRef<HTMLInputElement>(null)
  const feedback = useRef<HTMLParagraphElement>(null)
  const mounted = useRef(false)
  const inFlight = useRef(false)
  const [provider, setProvider] = useState<CustomModelProvider>(
    profile?.provider ?? providerPresets.claude.provider,
  )
  // A draft keeps the chosen quick-fill preset while endpoints are edited; a
  // saved connection is locked to its resolved Harness.
  const [draftPreset, setDraftPreset] = useState<ProviderPresetId>('claude')
  const harness = profile
    ? harnessForProvider(profile.provider)
    : providerPresets[draftPreset].harness
  const harnessPresets = presetsForHarness(harness)
  const activePreset: ProviderPreset = providerPresets[draftPreset]
  const envShorthands = harnessEnvironmentShorthands[harness]
  const [name, setName] = useState(profile?.name ?? '')
  const [variables, setVariables] = useState<Variable[]>(() =>
    profile
      ? profile.environmentNames.map((name) => variable(name, true))
      : environmentVariablesForPreset(providerPresets.claude).map(({ name, value }) =>
          variable(name, false, value),
        ),
  )
  const [showValues, setShowValues] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const credentialName = providerCredentialName(provider)
  const implicitAnthropicAuth =
    !profile && provider.type === 'anthropic' && !provider.authType && !provider.apiKeyEnv
  const applyPreset = (presetId: ProviderPresetId) => {
    const entry = providerPresets[presetId]
    setDraftPreset(presetId)
    setProvider(entry.provider)
    setVariables(
      environmentVariablesForPreset(entry).map(({ name, value }) => variable(name, false, value)),
    )
    setError(null)
  }
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useLayoutEffect(() => {
    if (visible) first.current?.focus()
    else {
      setVariables((current) => current.map((item) => (item.value ? { ...item, value: '' } : item)))
      setShowValues(false)
      setError(null)
    }
  }, [visible])
  useLayoutEffect(() => {
    if (visible && error) feedback.current?.focus()
  }, [error])
  const changeVariable = (id: string, change: Partial<Variable>) =>
    setVariables((current) =>
      current.map((item) => (item.id === id ? { ...item, ...change } : item)),
    )
  const save = async (): Promise<void> => {
    if (inFlight.current) return
    const parsed = providerProfileInputSchema.safeParse({
      ...(profile ? { id: profile.id } : {}),
      name,
      provider,
      environment: variables.flatMap<{ name: string; value: string | null }>(
        ({ name, value, saved, removed }) =>
          saved && removed ? [{ name, value: null }] : saved && !value ? [] : [{ name, value }],
      ),
    })
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path
      setError(
        path?.[0] === 'name'
          ? 'Enter a valid connection name.'
          : path?.[0] === 'provider' && path[1] === 'catalogUrl'
            ? 'Use a model catalogue endpoint on the same site as the endpoint.'
            : path?.[0] === 'provider'
              ? 'Check the endpoint or API key variable name.'
              : 'Use valid, unique variable names and check the size of the values.',
      )
      return
    }
    inFlight.current = true
    setBusy(true)
    busyChanged(true)
    setError(null)
    try {
      const { profile: connection, snapshot } = await window.cohort.saveProvider(parsed.data)
      updateSnapshot(snapshot)
      setVariables(connection.environmentNames.map((name) => variable(name, true)))
      setShowValues(false)
      if (mounted.current) saved()
    } catch (failure) {
      if (mounted.current) {
        const message = safeProviderError(failure)
        setError(
          variables.some(({ value }) => value && message.includes(value))
            ? 'The connection could not be saved. Check its configuration and try again.'
            : message,
        )
      }
    } finally {
      setBusy(false)
      busyChanged(false)
      inFlight.current = false
    }
  }
  return (
    <section
      className="provider-editor custom-connection-editor"
      aria-labelledby={`${id}-title`}
      onChange={() => {
        if (error) setError(null)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
        if (event.nativeEvent.isComposing) return
        event.preventDefault()
        void save()
      }}
    >
      <h4 id={`${id}-title`}>{profile ? 'Edit connection' : 'New custom connection'}</h4>
      <fieldset disabled={busy}>
        <label className="field" htmlFor={`${id}-name`}>
          Connection name (required)
        </label>
        <input
          ref={first}
          id={`${id}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={200}
          placeholder="e.g. Claude - Company gateway"
        />
        <label className="field" htmlFor={`${id}-harness`}>
          Harness
        </label>
        <select
          id={`${id}-harness`}
          disabled={Boolean(profile)}
          value={harness}
          onChange={(event) => {
            const next = event.target.value
            if (!isCustomHarnessId(next)) return
            applyPreset(customHarnesses[next].defaultPreset)
          }}
        >
          {Object.entries(customHarnesses).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {!profile && harnessPresets.length > 1 && (
          <div className="provider-quick-fill">
            <span className="field" id={`${id}-quickfill`}>
              Quick fill
            </span>
            <div className="provider-preset-list" role="group" aria-labelledby={`${id}-quickfill`}>
              {harnessPresets.map(({ id: presetId, preset: entry }) => (
                <button
                  key={presetId}
                  type="button"
                  className="provider-preset-chip"
                  aria-pressed={draftPreset === presetId}
                  onClick={() => applyPreset(presetId)}
                >
                  <VendorLogo logo={entry.logo} size={15} />
                  <span>{entry.label}</span>
                </button>
              ))}
            </div>
            {activePreset.preview && (
              <p className="muted provider-preview-note">
                Preview: preset addresses are not yet verified with a real account.
              </p>
            )}
          </div>
        )}
        {provider.type === 'cursor-api' && (
          <p className="muted">Cursor preview uses a user or service account API key.</p>
        )}
        {provider.type === 'gemini-api' && (
          <p className="muted">Preview: uses Google’s Gemini API endpoint only.</p>
        )}
        {'baseUrl' in provider && provider.type !== 'gemini-api' && (
          <>
            <label className="field" htmlFor={`${id}-endpoint`}>
              Endpoint (required)
            </label>
            <input
              id={`${id}-endpoint`}
              type="url"
              disabled={Boolean(profile)}
              value={provider.baseUrl}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => setProvider({ ...provider, baseUrl: event.target.value })}
              aria-describedby={profile ? `${id}-locked` : undefined}
              required
            />
            {provider.type === 'anthropic' && (!profile || provider.catalogUrl) && (
              <>
                <label className="field" htmlFor={`${id}-catalogue`}>
                  Model catalogue endpoint (optional)
                </label>
                <input
                  id={`${id}-catalogue`}
                  type="url"
                  disabled={Boolean(profile)}
                  value={provider.catalogUrl ?? ''}
                  placeholder="Uses the endpoint's /v1/models"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  aria-describedby={profile ? `${id}-locked` : undefined}
                  onChange={(event) => {
                    const { catalogUrl: _previous, ...rest } = provider
                    const next = event.target.value.trim()
                    setProvider(next ? { ...rest, catalogUrl: next } : rest)
                  }}
                />
              </>
            )}
            {profile && (
              <p className="muted" id={`${id}-locked`}>
                Create a new connection to change its endpoint or authentication.
              </p>
            )}
          </>
        )}
        {provider.type === 'anthropic' && (
          <>
            <label className="field" htmlFor={`${id}-auth`}>
              Authentication
            </label>
            <select
              id={`${id}-auth`}
              disabled={Boolean(profile)}
              value={provider.authType ?? 'api-key'}
              onChange={(event) => {
                const authType = event.target.value === 'bearer' ? 'bearer' : 'api-key'
                const nextName = provider.apiKeyEnv ?? ANTHROPIC_AUTH_ENV[authType]
                setProvider({ ...provider, authType })
                setVariables((current) => {
                  if (nextName === credentialName) return current
                  if (
                    current.some(
                      (item) => item.name.trim().toUpperCase() === nextName.toUpperCase(),
                    )
                  )
                    return current.filter((item) => item.name !== credentialName || item.value)
                  return current.map((item) =>
                    item.name === credentialName ? { ...item, name: nextName, value: '' } : item,
                  )
                })
              }}
            >
              <option value="api-key">
                API key ({provider.apiKeyEnv ?? ANTHROPIC_AUTH_ENV['api-key']})
              </option>
              <option value="bearer">
                Bearer token ({provider.apiKeyEnv ?? ANTHROPIC_AUTH_ENV.bearer})
              </option>
            </select>
          </>
        )}
        {provider.type === 'openai' && (
          <>
            <label className="field" htmlFor={`${id}-api-env`}>
              API key variable (optional for local servers)
            </label>
            <input
              id={`${id}-api-env`}
              disabled={Boolean(profile)}
              value={provider.apiKeyEnv ?? ''}
              placeholder="No authentication"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              onChange={(event) => {
                const next = event.target.value
                setProvider({ ...provider, apiKeyEnv: next || undefined })
                setVariables((current) => {
                  if (credentialName)
                    return current.flatMap((item) =>
                      item.name !== credentialName
                        ? [item]
                        : next
                          ? [{ ...item, name: next, value: '' }]
                          : [],
                    )
                  return next ? [...current, variable(next)] : current
                })
              }}
            />
          </>
        )}
        <div className="provider-environment">
          <div className="provider-environment-header">
            <strong id={`${id}-env`}>Environment variables</strong>
            <button
              type="button"
              className="icon-button provider-secret-toggle"
              aria-label="Show secret values"
              aria-pressed={showValues}
              title={showValues ? 'Hide values' : 'Show values'}
              onClick={() => setShowValues((current) => !current)}
            >
              {showValues ? (
                <Eye size={14} aria-hidden="true" />
              ) : (
                <EyeOff size={14} aria-hidden="true" />
              )}
            </button>
          </div>
          <p id={`${id}-help`} className="muted">
            Values are encrypted and never shown again.{' '}
            {implicitAnthropicAuth
              ? `Enter one Anthropic credential. Providing only ${ANTHROPIC_AUTH_ENV.bearer} uses Bearer token authentication.`
              : credentialName && `This connection reads ${credentialName}.`}
          </p>
          <div
            className="provider-secret-list"
            role="group"
            aria-labelledby={`${id}-env`}
            aria-describedby={`${id}-help`}
          >
            {variables
              .filter(({ removed }) => !removed)
              .map((entry) => (
                <div className="provider-secret-row" key={entry.id}>
                  <label className="field" htmlFor={`${id}-${entry.id}-name`}>
                    Variable name
                    <input
                      id={`${id}-${entry.id}-name`}
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      readOnly={entry.saved}
                      value={entry.name}
                      onChange={(e) => changeVariable(entry.id, { name: e.target.value })}
                    />
                  </label>
                  <label className="field" htmlFor={`${id}-${entry.id}-value`}>
                    Secret value
                    <input
                      id={`${id}-${entry.id}-value`}
                      type={showValues ? 'text' : 'password'}
                      autoComplete="new-password"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      placeholder={entry.saved ? 'Saved - enter to replace' : undefined}
                      value={entry.value}
                      onChange={(e) => changeVariable(entry.id, { value: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    aria-label={`Remove ${entry.name || 'variable'}`}
                    onClick={() =>
                      entry.saved
                        ? changeVariable(entry.id, { removed: true, value: '' })
                        : setVariables((current) => current.filter(({ id }) => id !== entry.id))
                    }
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
          </div>
          <div className="provider-environment-actions">
            <button
              type="button"
              onClick={() => setVariables((current) => [...current, variable()])}
            >
              <Plus size={14} aria-hidden="true" /> Add variable
            </button>
            {envShorthands.length > 0 && (
              <div
                className="provider-env-shorthands"
                role="group"
                aria-label="Variable shorthands"
              >
                {envShorthands.map((shorthand) => {
                  const exists = variables.some(
                    (item) =>
                      !item.removed &&
                      item.name.trim().toUpperCase() === shorthand.name.toUpperCase(),
                  )
                  return (
                    <button
                      key={shorthand.name}
                      type="button"
                      className="provider-env-chip"
                      disabled={exists}
                      title={`${shorthand.description} (default: ${shorthand.value})`}
                      onClick={() =>
                        setVariables((current) => {
                          const removed = current.find(
                            (item) =>
                              item.removed &&
                              item.name.trim().toUpperCase() === shorthand.name.toUpperCase(),
                          )
                          if (removed)
                            return current.map((item) =>
                              item.id === removed.id
                                ? { ...item, removed: false, value: shorthand.value }
                                : item,
                            )
                          return [...current, variable(shorthand.name, false, shorthand.value)]
                        })
                      }
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span className="mono">{shorthand.name}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
        <div className="actions">
          <button type="button" className="primary" onClick={() => void save()}>
            {busy ? 'Saving...' : 'Save connection'}
          </button>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
      <p
        className={error ? 'error' : 'sr-only'}
        ref={feedback}
        tabIndex={error ? -1 : undefined}
        role="status"
      >
        {error}
      </p>
    </section>
  )
}
