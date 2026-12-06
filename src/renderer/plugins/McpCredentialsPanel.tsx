import { useId, useState } from 'react'
import { COMMAND } from '../../shared/command-types'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { MCP_ISSUE_MESSAGE, type McpPlugin } from '../../shared/plugin-library'
import { useAsyncAction } from '../components/useAsyncAction'
import { ConversationPluginPanel } from './ConversationPluginPanel'
import { PluginCredentialsFields } from './PluginCredentialsFields'
import { pluginError } from './plugin-errors'
import { samePluginDefinition } from './plugin-import-target'
import './plugins.css'

interface Props {
  plugin: McpPlugin
  activityId: string
  panelId: string
  snapshot: WorkspaceSnapshot
  updateSnapshot(value: WorkspaceSnapshot): void
  close(): void
}

export function McpCredentialsPanel({
  plugin,
  activityId,
  panelId,
  snapshot,
  updateSnapshot,
  close,
}: Props) {
  const id = useId()
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const current = snapshot.settings?.global.plugins.find(
    (entry) => entry.plugin.id === plugin.id,
  )?.plugin
  const stale = !current || !samePluginDefinition(current, plugin)
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(''),
    onError: (failure) => setError(pluginError(failure, [values])),
  })
  const requestClose = () => {
    if (!busy) close()
  }

  const save = () =>
    void execute(async () => {
      const next = await window.cohort.command({
        type: COMMAND.savePluginCredentials,
        id: plugin.id,
        activityId,
        expected: plugin,
        credentials: values,
        clear: [],
      })
      updateSnapshot(next)
      setValues({})
      const result = next.activities.find((item) => item.id === activityId)?.mcpIssue?.check
      if (result?.ready) close()
      else
        setError(
          `Credentials saved, but the connection could not be verified.${result?.kind ? ` ${MCP_ISSUE_MESSAGE[result.kind]}` : ''}`,
        )
    })

  return (
    <ConversationPluginPanel id={panelId} titleId={`${id}-title`} requestClose={requestClose}>
      <header className="plugin-dialog-header">
        <div>
          <span className="eyebrow">MCP connection recovery</span>
          <h2 id={`${id}-title`}>Update credentials for {plugin.name}</h2>
        </div>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <div className="plugin-dialog-body">
          <p className="muted">
            Checking discovers tools only. It will not replay the failed action.
          </p>
          <p className="muted">
            The new credential applies to all Agents using this library connection.
          </p>
          <code className="plugin-command">
            {plugin.transport === 'http'
              ? plugin.url
              : JSON.stringify([plugin.command, ...plugin.args])}
          </code>
          {plugin.transport === 'stdio' && (
            <p className="warning">Saving and checking runs the displayed command locally.</p>
          )}
          <fieldset className="plugin-form" disabled={busy || stale}>
            <PluginCredentialsFields
              plugin={plugin}
              values={values}
              saved={snapshot.pluginCredentialNames?.[plugin.id]}
              change={setValues}
            />
          </fieldset>
        </div>
        <footer className="plugin-dialog-footer">
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : (
            stale && (
              <p className="warning" role="status">
                This connection changed. Reopen this form.
              </p>
            )
          )}
          <div className="actions">
            <button type="button" disabled={busy} onClick={requestClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={busy || stale || !Object.keys(values).length}
            >
              {busy ? 'Saving and checking…' : 'Save and check'}
            </button>
          </div>
        </footer>
      </form>
    </ConversationPluginPanel>
  )
}
