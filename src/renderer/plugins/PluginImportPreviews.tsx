import { PluginCredentialsFields } from './PluginCredentialsFields'

import type { PluginImportState } from './usePluginImport'

export function renderPluginImportPreviews({
  type,
  form,
  inline = false,
}: {
  type: 'skill' | 'mcp'
  form: PluginImportState
  inline?: boolean
}) {
  const {
    preview,
    selected,
    drafts,
    setDrafts,
    checks,
    setChecks,
    checkingId,
    batch,
    toggle,
    check,
  } = form
  const showDefinition = !inline || form.method === 'config'
  return type === 'skill'
    ? preview!.skills.map((skill) => (
        <article className="plugin-preview-card" key={skill.id}>
          <label className="checkbox">
            <input
              type="checkbox"
              aria-label={`Import ${skill.name}`}
              checked={selected.includes(skill.id)}
              onChange={(event) => toggle(skill.id, event.target.checked)}
            />
            <strong>{skill.name}</strong>
          </label>
          <p>{skill.description}</p>
          <p className="muted plugin-source">{skill.source}</p>
          {skill.revision && (
            <p className="muted plugin-source">
              Pinned commit <code>{skill.revision}</code>
            </p>
          )}
          {skill.scripts.length > 0 && (
            <p className="warning">
              Contains scripts. Import does not run them; review the source before use.
            </p>
          )}
          <details>
            <summary>Included files ({skill.files.length})</summary>
            <ul>
              {skill.files.map((file) => (
                <li key={file}>
                  <code>{file}</code>
                </li>
              ))}
            </ul>
          </details>
        </article>
      ))
    : drafts.map((draft) => (
        <article className="plugin-preview-card" key={draft.plugin.id}>
          {showDefinition && (
            <>
              <label className="checkbox">
                <input
                  type="checkbox"
                  aria-label={`Import ${draft.plugin.name}`}
                  checked={selected.includes(draft.plugin.id)}
                  onChange={(event) => toggle(draft.plugin.id, event.target.checked)}
                />
                <strong>{draft.plugin.name}</strong>
              </label>
              {!batch && (
                <p className="muted">
                  {draft.plugin.transport === 'http' ? 'Remote HTTP service' : 'Local process'}
                </p>
              )}
              <code className="plugin-command">
                {draft.plugin.transport === 'http'
                  ? draft.plugin.url
                  : JSON.stringify([draft.plugin.command, ...draft.plugin.args])}
              </code>
            </>
          )}
          {draft.plugin.transport === 'stdio' && (
            <p className="warning">
              Start and check runs this command on your device. Package runners may download
              dependencies. Only check a command you trust.
            </p>
          )}
          <PluginCredentialsFields
            plugin={draft.plugin}
            values={draft.credentials}
            compact={batch}
            change={(credentials) => {
              setDrafts((current) =>
                current.map((item) =>
                  item.plugin.id === draft.plugin.id ? { ...item, credentials } : item,
                ),
              )
              setChecks((current) => {
                const next = { ...current }
                delete next[draft.plugin.id]
                return next
              })
            }}
          />
          <button
            type="button"
            className={batch ? 'mcp-batch-check' : undefined}
            disabled={batch && !selected.includes(draft.plugin.id)}
            aria-label={batch ? `Connect and check ${draft.plugin.name}` : undefined}
            onClick={() => check(draft)}
          >
            {checkingId === draft.plugin.id
              ? 'Checking...'
              : draft.plugin.transport === 'http'
                ? 'Connect and check'
                : 'Start and check'}
          </button>
          {checks[draft.plugin.id] && (
            <div
              className={`plugin-check ${checks[draft.plugin.id]!.status === 'ready' ? '' : 'error'}`}
              role={checks[draft.plugin.id]!.status === 'ready' ? 'status' : 'alert'}
            >
              <p>{checks[draft.plugin.id]!.message}</p>
              {checks[draft.plugin.id]!.tools.length > 0 && (
                <details open={batch ? undefined : true}>
                  <summary>Available tools ({checks[draft.plugin.id]!.tools.length})</summary>
                  <ul>
                    {checks[draft.plugin.id]!.tools.map((tool) => (
                      <li key={tool.id}>
                        <strong>{tool.name}</strong>
                        <span className="muted"> {tool.description}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </article>
      ))
}
