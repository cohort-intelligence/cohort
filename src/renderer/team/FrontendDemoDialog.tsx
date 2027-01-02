import { useId, useState } from 'react'
import { errorMessage, type WorkspaceSnapshot } from '../../shared/contracts'
import { useAsyncAction } from '../components/useAsyncAction'
import { useNativeDialog } from '../components/useNativeDialog'
import { addDemoCapability, browserCommand, designSource, type DemoKind } from './frontend-demo'

const choices = [
  {
    kind: 'skill',
    name: 'frontend-design',
    suggested: 'UI Designer',
    source: designSource,
    detail: 'Download design instructions from Anthropic on GitHub. No scripts run during import.',
  },
  {
    kind: 'mcp',
    name: 'Playwright MCP',
    suggested: 'Tester',
    source: browserCommand,
    detail:
      'Requires Node.js 20+, npx and Chrome. Starting this server downloads and runs third-party code with your OS permissions. It uses an isolated browser profile.',
  },
] as const

export function FrontendDemoDialog({
  snapshot,
  updateSnapshot,
  close,
}: {
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  close(): void
}) {
  const dialog = useNativeDialog()
  const title = useId()
  const templates = snapshot.settings?.global.agentTemplates ?? []
  const [targets, setTargets] = useState(
    () =>
      new Map<DemoKind, string>(
        choices.map(({ kind, suggested }) => {
          const matches = templates.filter((t) => t.name === suggested)
          return [kind, matches.length === 1 ? matches[0]!.id : '']
        }),
      ),
  )
  const [done, setDone] = useState<DemoKind[]>([])
  const [error, setError] = useState('')
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(''),
    onError: (e) => setError(errorMessage(e)),
  })
  const pending = choices.filter(({ kind }) => targets.has(kind) && !done.includes(kind))
  const complete = done.length > 0 && !pending.length
  const apply = () =>
    execute(async () => {
      let current = snapshot
      for (const { kind } of pending) {
        const id = targets.get(kind)
        const target = current.settings?.global.agentTemplates.find((t) => t.id === id)
        if (id && !target)
          throw new Error('Select an available template before adding this capability.')
        current = await addDemoCapability(window.cohort, kind, target, updateSnapshot)
        setDone((previous) => [...previous, kind])
      }
    })
  return (
    <dialog
      className="modal agent-create-dialog"
      ref={dialog}
      aria-labelledby={title}
      onClose={close}
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
    >
      <header className="agent-create-header">
        <h2 id={title}>Frontend demo</h2>
      </header>
      <div className="agent-create-body">
        <p>
          Import or reuse matching capabilities in Skills &amp; MCP. Only the selected templates
          change. Existing teammates and tool permissions stay unchanged.
        </p>
        {choices.map(({ kind, name, detail, source, suggested }) => {
          const selected = targets.has(kind)
          const saved = done.includes(kind)
          return (
            <fieldset
              key={kind}
              className="agent-card-fields template-row"
              disabled={busy || saved}
            >
              <div className="template-summary">
                <label>
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={(event) => {
                      const next = new Map(targets)
                      if (event.target.checked) next.set(kind, '')
                      else next.delete(kind)
                      setTargets(next)
                      setError('')
                    }}
                  />{' '}
                  <strong>{name}</strong>
                  {saved && ' · Saved'}
                </label>
                <small className="muted">{detail}</small>
                <code>{source}</code>
                {selected && (
                  <label className="field">
                    {name} target
                    <select
                      value={targets.get(kind)}
                      onChange={(event) =>
                        setTargets(new Map(targets).set(kind, event.target.value))
                      }
                    >
                      <option value="">Library only</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.name === suggested ? ' (suggested)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </fieldset>
          )
        })}
        {error && (
          <p className="error" role="alert">
            {error} Completed imports stay in the library. Retry to reuse them.
          </p>
        )}
        <p role="status">
          {busy
            ? 'Adding selected capabilities…'
            : complete
              ? done.some((kind) => targets.get(kind))
                ? 'Saved. Create teammates from the updated templates to use them.'
                : 'Saved. No Agent templates were changed.'
              : 'No browser or MCP server starts during setup.'}
        </p>
        {done.includes('mcp') && (
          <p>In Skills &amp; MCP, choose Start and check for Playwright before using it.</p>
        )}
      </div>
      <footer className="agent-create-footer">
        <div className="actions">
          <button disabled={busy} onClick={close}>
            {done.length ? 'Done' : 'Cancel'}
          </button>
          {!complete && (
            <button
              className="primary"
              disabled={busy || !pending.length}
              onClick={() => void apply()}
            >
              Add selected
            </button>
          )}
        </div>
      </footer>
    </dialog>
  )
}
