import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { errorMessage, type WorkspaceSnapshot } from '../../shared/contracts'
import type {
  PluginUpdateItem,
  PluginUpdatePreview,
  PluginUpdateResult,
} from '../../shared/plugin-updates'
import { useAsyncAction } from '../components/useAsyncAction'
import { useNativeDialog } from '../components/useNativeDialog'
import './plugins.css'

const labels = {
  ready: 'Ready to update',
  current: 'Up to date',
  skipped: 'Skipped',
  failed: 'Failed',
  updated: 'Updated',
}

interface Check {
  id: string
  githubRef?: string
}

interface Props {
  pluginId?: string
  snapshot: WorkspaceSnapshot
  close(): void
  reportError(error: unknown): void
}

function UpdateRow({ item, result }: { item: PluginUpdateItem; result?: PluginUpdateResult }) {
  const status = result?.status ?? item.status
  return (
    <li className="plugin-update-row">
      <div className="plugin-library-heading">
        <h3>{item.name}</h3>
        <span className={`plugin-status ${status === 'updated' ? 'ready' : ''}`}>
          {labels[status]}
        </span>
      </div>
      <p className="muted plugin-update-version">
        Version <code>{item.currentVersion}</code>
        {item.nextVersion && item.nextVersion !== item.currentVersion && (
          <>
            {' '}
            <span aria-label="to">&rarr;</span> <code>{item.nextVersion}</code>
          </>
        )}
      </p>
      <p className={status === 'failed' ? 'error' : 'muted'}>{result?.message ?? item.message}</p>
      {(item.changes.length > 0 || item.affected.length > 0 || item.preserved.length > 0) && (
        <details open={item.connectionChanged || undefined}>
          <summary>Changes and Team impact</summary>
          {item.changes.length > 0 && (
            <ul>
              {item.changes.map((change, index) => (
                <li key={index}>{change}</li>
              ))}
            </ul>
          )}
          {item.affected.length > 0 && (
            <p>Agents using this definition: {item.affected.join(', ')}</p>
          )}
          {item.preserved.length > 0 && (
            <p>Custom Team definitions kept: {item.preserved.join(', ')}</p>
          )}
        </details>
      )}
    </li>
  )
}

export function PluginUpdateDialog({ pluginId, snapshot, close, reportError }: Props) {
  const entry = pluginId
    ? snapshot.settings?.global.plugins.find(({ plugin }) => plugin.id === pluginId)
    : undefined
  const [github] = useState(entry?.source.type === 'github')
  const [initialRef] = useState(entry?.source.ref ?? '')
  const [githubRef, setGithubRef] = useState(initialRef)
  const [check, setCheck] = useState<Check | null>(() =>
    github && !initialRef
      ? null
      : { id: crypto.randomUUID(), ...(github ? { githubRef: initialRef } : {}) },
  )
  const [review, setReview] = useState<{ id: string; items: PluginUpdatePreview; error?: string }>()
  const [results, setResults] = useState<PluginUpdateResult[]>([])
  const [applyError, setApplyError] = useState<string>()
  const id = useId()
  const referenceInput = useRef<HTMLInputElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const resultHeading = useRef<HTMLParagraphElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const dialog = useNativeDialog(github && !initialRef ? referenceInput : closeButton)
  const { busy: saving, execute } = useAsyncAction({
    onStart: () => setApplyError(undefined),
    onError: (error) => setApplyError(errorMessage(error)),
  })

  useEffect(() => {
    if (!check) return
    let active = true
    void window.cohort.previewPluginUpdates({ ...check, ...(pluginId ? { pluginId } : {}) }).then(
      (items) => {
        if (active) setReview({ id: check.id, items })
      },
      (error: unknown) => {
        if (active) setReview({ id: check.id, items: [], error: errorMessage(error) })
      },
    )
    return () => {
      active = false
      void window.cohort.cancelPluginUpdate(check.id).catch(reportError)
    }
  }, [check, pluginId, reportError])

  useLayoutEffect(() => {
    if (!results.length) return
    body.current?.scrollTo(0, 0)
    resultHeading.current?.focus({ preventScroll: true })
  }, [results])

  const currentReview = check && review?.id === check.id ? review : undefined
  const checking = Boolean(check && !currentReview)
  const items = currentReview?.items ?? []
  const ready = items.filter(({ status }) => status === 'ready')
  const updated = results.filter(({ status }) => status === 'updated').length
  const failures = results.length - updated
  const finished = !!results.length && !failures
  const ref = githubRef.trim()
  const refChanged = github && ref !== check?.githubRef
  const blocked = Boolean(snapshot.settings?.globalError)
  const canApply =
    !refChanged && !blocked && !saving && (results.length ? failures > 0 : ready.length > 0)
  const done = finished || Boolean(currentReview && !currentReview.error && !ready.length)
  const statusMessage = saving
    ? 'Applying reviewed updates...'
    : checking
      ? 'Checking saved sources...'
      : results.length
        ? `${updated} updated${failures ? `, ${failures} failed` : ''}.`
        : currentReview && !currentReview.error
          ? items.length === ready.length
            ? `${ready.length} ready to update.`
            : `${ready.length} ready to update, ${items.length - ready.length} not changing.`
          : null
  const checkAgain = () => {
    if ((github && !ref) || checking || saving) return
    setApplyError(undefined)
    setResults([])
    setCheck({ id: crypto.randomUUID(), ...(github ? { githubRef: ref } : {}) })
  }
  const apply = () => {
    if (!check || !canApply) return
    void execute(async () => {
      const applied = await window.cohort.applyPluginUpdates(check.id)
      setResults((previous) => [
        ...previous.filter(({ id }) => !applied.some((item) => item.id === id)),
        ...applied,
      ])
    })
  }

  return (
    <dialog
      ref={dialog}
      className="plugin-dialog plugin-update-dialog"
      aria-labelledby={`${id}-title`}
      closedby={saving ? 'none' : 'closerequest'}
      onClose={close}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <header className="plugin-dialog-header">
        <h2 id={`${id}-title`}>
          {pluginId
            ? `Update ${entry?.plugin.name ?? 'Plugin'}`
            : 'Update all Skills & MCP servers'}
        </h2>
      </header>
      <div className="plugin-dialog-body" ref={body}>
        {github && !finished && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              checkAgain()
            }}
          >
            <label className="field">
              GitHub branch or commit
              <input
                ref={referenceInput}
                value={githubRef}
                maxLength={1024}
                disabled={checking || saving}
                onChange={(event) => setGithubRef(event.target.value)}
              />
            </label>
          </form>
        )}
        {!check && (
          <p className="muted">
            Choose which branch or commit to check. The installed Skill does not change until you
            apply the update.
          </p>
        )}
        {currentReview?.error && (
          <p className="error" role="alert">
            {currentReview.error}
          </p>
        )}
        {applyError && (
          <p className="error" role="alert">
            {applyError}
          </p>
        )}
        {blocked && !done && !checking && (
          <p className="warning">Resolve global settings errors before applying updates.</p>
        )}
        {refChanged && check && <p className="muted">Check the new reference before applying.</p>}
        {statusMessage && (
          <p className="plugin-update-summary" role="status" tabIndex={-1} ref={resultHeading}>
            {statusMessage}
          </p>
        )}
        {items.length > 0 && (
          <ul className="plugin-update-list">
            {items.map((item) => (
              <UpdateRow
                key={item.id}
                item={item}
                result={results.find(({ id }) => id === item.id)}
              />
            ))}
          </ul>
        )}
      </div>
      <footer className="plugin-dialog-footer">
        <div className="actions">
          <button
            type="button"
            ref={closeButton}
            className={done && !refChanged ? 'primary' : undefined}
            disabled={saving}
            onClick={() => dialog.current?.requestClose()}
          >
            {done || results.length ? 'Done' : 'Cancel'}
          </button>
          {!checking &&
            !finished &&
            (!check || refChanged || failures > 0 || applyError || currentReview?.error) && (
              <button
                type="button"
                className={!canApply ? 'primary' : undefined}
                disabled={saving || (github && !ref)}
                onClick={checkAgain}
              >
                {check ? 'Check again' : 'Check for updates'}
              </button>
            )}
          {!finished && !refChanged && ready.length > 0 && (
            <button className="primary" type="button" disabled={!canApply} onClick={apply}>
              {failures
                ? 'Retry failed updates'
                : ready.some(({ connectionChanged }) => connectionChanged)
                  ? 'Apply connection change'
                  : pluginId
                    ? 'Apply update'
                    : `Apply ${ready.length} ${ready.length === 1 ? 'update' : 'updates'}`}
            </button>
          )}
        </div>
      </footer>
    </dialog>
  )
}
