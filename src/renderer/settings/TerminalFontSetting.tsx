import { useId, useState } from 'react'
import { errorMessage } from '../../shared/contracts/errors'
import { useAsyncAction } from '../components/useAsyncAction'

export function TerminalFontSetting({
  family,
  save,
  disabled,
}: {
  family: string | null
  save(family: string | null): Promise<boolean>
  disabled: boolean
}) {
  const id = useId()
  const [families, setFamilies] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(null),
    onError: (failure) => setError(errorMessage(failure)),
  })
  const savedUnlisted = family !== null && !families?.includes(family)

  return (
    <div className="setting-item">
      <h3>
        <label htmlFor={id}>Terminal font</label>
      </h3>
      <div className="settings-terminal-font">
        <select
          id={id}
          name="terminalFontFamily"
          value={family ?? ''}
          disabled={disabled || busy || (!family && !families?.length)}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            const value = event.currentTarget.value
            void execute(async () => {
              setStatus('Saving terminal font...')
              await save(value || null)
            })
          }}
        >
          <option value="">Automatic</option>
          {savedUnlisted && (
            <option value={family}>
              {family}
              {families && ' (unavailable)'}
            </option>
          )}
          {families?.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={disabled}
          aria-disabled={busy || undefined}
          onClick={() =>
            void execute(async () => {
              setStatus('Loading installed fonts...')
              setFamilies(await window.cohort.terminal.listFontFamilies())
            })
          }
        >
          {families ? 'Refresh font list' : 'Load installed fonts'}
        </button>
      </div>
      <p className="setting-hint muted" id={`${id}-hint`}>
        Choose a monospace font. For prompt icons, use a Nerd Font Mono.
      </p>
      {busy && (
        <p className="muted" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          Could not update terminal fonts: {error}
        </p>
      )}
      {!busy && !error && families?.length === 0 && (
        <p className="muted" role="status">
          No installed fonts were found. Automatic is still available.
        </p>
      )}
    </div>
  )
}
