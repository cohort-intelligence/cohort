import { useId, useState } from 'react'
import {
  BUILTIN_PROVIDERS,
  TOOL_PERMISSION,
  defaultToolSettings,
  toolPermissionSchema,
  type ToolCatalogEntry,
  type ToolSettings,
} from '../../shared/tool-settings'

interface Props {
  value: ToolSettings | undefined
  catalog: ToolCatalogEntry[]
  change(value: ToolSettings): void
}

const LABELS = {
  auto: 'Auto / no confirmation',
  ask: 'Ask / every call',
  ask_once: 'Ask once / this conversation',
  deny: 'Deny / never run',
}

export function ToolSettingsEditor({ value, catalog, change }: Props) {
  const settings = value ?? defaultToolSettings()
  const prefix = useId()
  const [newId, setNewId] = useState('')
  const entries = new Map(catalog.map((entry) => [entry.id, entry]))
  entries.set('builtin/shell', {
    id: 'builtin/shell',
    name: 'shell',
    provider: 'Shell',
    defaultPermission: 'ask_once',
  })
  for (const id of Object.keys(settings.permissions)) {
    if (!entries.has(id))
      entries.set(id, { id, name: id, provider: 'Configured tool', defaultPermission: 'ask' })
  }
  const permission = (id: string, mode: string) => {
    const permissions = { ...settings.permissions }
    if (!mode) delete permissions[id]
    else permissions[id] = toolPermissionSchema.parse(mode)
    change({ ...settings, permissions })
  }
  return (
    <section aria-labelledby={`${prefix}-title`}>
      <h3 id={`${prefix}-title`}>Tool permissions</h3>
      <p className="muted" id={`${prefix}-help`}>
        Tools can access other directories; this is not an OS sandbox. Ask once persists for all
        arguments and Agents in this discussion. Git and Fetch require uv/uvx and may download
        server packages.
      </p>
      <fieldset aria-describedby={`${prefix}-help`}>
        <legend>Built-in providers</legend>
        {BUILTIN_PROVIDERS.map((id) => (
          <label className="checkbox" key={id}>
            <input
              type="checkbox"
              checked={settings.builtins.includes(id)}
              onChange={(event) =>
                change({
                  ...settings,
                  builtins: event.target.checked
                    ? [...settings.builtins, id]
                    : settings.builtins.filter((entry) => entry !== id),
                })
              }
            />
            {id}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>Per-tool overrides</summary>
        {[...entries.values()]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((entry) => (
            <label className="field" key={entry.id}>
              {entry.provider} / {entry.id}
              <select
                value={settings.permissions[entry.id] ?? ''}
                aria-label={`Permission for ${entry.id}`}
                onChange={(event) => permission(entry.id, event.target.value)}
              >
                <option value="">Default ({LABELS[entry.defaultPermission]})</option>
                {Object.values(TOOL_PERMISSION).map((mode) => (
                  <option value={mode} key={mode}>
                    {LABELS[mode]}
                  </option>
                ))}
              </select>
            </label>
          ))}
        <label className="field" htmlFor={`${prefix}-id`}>
          Tool ID
        </label>
        <input
          id={`${prefix}-id`}
          name="toolId"
          value={newId}
          placeholder="github/pull_request_read"
          maxLength={320}
          onChange={(event) => setNewId(event.target.value)}
        />
        <button
          type="button"
          disabled={!newId.trim()}
          onClick={() => {
            permission(newId.trim(), 'ask')
            setNewId('')
          }}
        >
          Add tool override
        </button>
      </details>
    </section>
  )
}
