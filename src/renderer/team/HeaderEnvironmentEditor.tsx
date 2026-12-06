import { useState } from 'react'

interface Props {
  value: Record<string, string>
  change(value: Record<string, string>): void
}

export function HeaderEnvironmentEditor({ value, change }: Props) {
  const [error, setError] = useState('')
  return (
    <fieldset>
      <legend>HTTP headers from environment</legend>
      <p className="muted">
        Variable names only, never credentials. Authorization values must include their scheme.
      </p>
      {Object.entries(value).map(([header, name], index) => (
        <div key={index}>
          <label className="field">
            Header name
            <input
              value={header}
              onChange={(event) => {
                const next = event.target.value
                if (next !== header && Object.hasOwn(value, next)) {
                  setError('Header names must be unique.')
                  return
                }
                setError('')
                change(
                  Object.fromEntries(
                    Object.entries(value).map(([key, entry]) => [
                      key === header ? next : key,
                      entry,
                    ]),
                  ),
                )
              }}
            />
          </label>
          <label className="field">
            Environment variable for {header || 'header'}
            <input
              value={name}
              placeholder="SERVICE_AUTHORIZATION"
              onChange={(event) => change({ ...value, [header]: event.target.value })}
            />
          </label>
          <button
            type="button"
            onClick={() =>
              change(Object.fromEntries(Object.entries(value).filter(([key]) => key !== header)))
            }
          >
            Remove header
          </button>
        </div>
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => {
          let header = 'Authorization'
          let index = 1
          while (Object.hasOwn(value, header)) header = `X-Header-${index++}`
          change({ ...value, [header]: '' })
        }}
      >
        Add header reference
      </button>
    </fieldset>
  )
}
