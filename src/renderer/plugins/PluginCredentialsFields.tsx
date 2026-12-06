import { pluginEnvironmentNames, type McpPlugin } from '../../shared/plugin-library'

interface Props {
  plugin: McpPlugin
  values: Record<string, string>
  saved?: readonly string[]
  clear?: readonly string[]
  compact?: boolean
  change(values: Record<string, string>): void
  changeClear?(names: string[]): void
}

export function PluginCredentialsFields({
  plugin,
  values,
  saved = [],
  clear = [],
  compact = false,
  change,
  changeClear,
}: Props) {
  const names = pluginEnvironmentNames(plugin)
  if (!names.length) return null
  return (
    <div className="plugin-credentials">
      {!compact && (
        <p className="muted">
          Encrypted locally; excluded from Team exports. Blank uses saved values or the app
          environment. Authorization includes its scheme unless a prefix is shown.
        </p>
      )}
      {names.map((name) => {
        const header = compact
          ? Object.keys(plugin.headerEnvironment ?? {}).find(
              (key) => plugin.headerEnvironment?.[key] === name,
            )
          : undefined
        const label = header ?? name
        return (
          <div key={name}>
            <label className="field">
              {label}
              <input
                type="password"
                disabled={clear.includes(name)}
                autoComplete="off"
                spellCheck={false}
                aria-label={`${label} for ${plugin.name}`}
                value={values[name] ?? ''}
                maxLength={65536}
                placeholder={
                  saved.includes(name) && !clear.includes(name)
                    ? 'Saved securely / enter to replace'
                    : header === 'Authorization' && !plugin.headerPrefixes?.[header]
                      ? 'e.g. Bearer token'
                      : 'Value or application environment'
                }
                onChange={(event) => {
                  const next = { ...values }
                  if (event.target.value) next[name] = event.target.value
                  else delete next[name]
                  change(next)
                }}
              />
              {Object.entries(plugin.headerEnvironment ?? {})
                .filter(([, variable]) => variable === name)
                .map(([header]) =>
                  plugin.headerPrefixes?.[header] ? (
                    <span className="muted" key={header}>
                      {header} adds {plugin.headerPrefixes[header]!.trim()} automatically; enter
                      only the token.
                    </span>
                  ) : null,
                )}
            </label>
            {saved.includes(name) && changeClear && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  disabled={Boolean(values[name])}
                  checked={clear.includes(name)}
                  onChange={(event) =>
                    changeClear(
                      event.target.checked
                        ? [...clear, name]
                        : clear.filter((item) => item !== name),
                    )
                  }
                />
                Remove saved {name}
              </label>
            )}
          </div>
        )
      })}
    </div>
  )
}
