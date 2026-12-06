import { ToolImportSources } from './ToolImportSources'
import { ToolImportReview, type ToolImportFilter } from './ToolImportReview'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Check } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { useToolImport } from './useToolImport'
import { useNativeDialog } from '../components/useNativeDialog'
import './plugins.css'
import { pluginTargetState, type PluginImportTarget } from './plugin-import-target'
import type { PluginDialogOptions } from './PluginLibraryContext'

interface Props {
  projectId?: string
  target?: PluginImportTarget
  mode?: PluginDialogOptions['mode']
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  reportError(error: unknown): void
  close(): void
}

export function ImportFromToolsDialog({
  projectId,
  target,
  mode,
  snapshot,
  updateSnapshot,
  reportError,
  close,
}: Props) {
  const id = useId()
  const dialog = useNativeDialog()
  const title = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const doneButton = useRef<HTMLButtonElement>(null)
  const direct = mode === 'chat'
  const form = useToolImport({
    projectId,
    snapshot,
    updateSnapshot,
    reportError,
    target,
    direct,
    completed: () => dialog.current?.close(),
  })
  const targetName = target
    ? pluginTargetState(snapshot, target)?.member.name.trim() || 'this Agent'
    : ''
  const [filter, setFilter] = useState<ToolImportFilter>('all')
  const committing = form.operation === 'commit'
  const reading = form.operation === 'scan'
  const results = form.progress
  const importedCount = results?.imported.length ?? 0
  const done = form.step === 'done'
  const showSources = form.step === 'sources' && !form.selectionPending
  const showCandidates =
    !form.selectionPending && (form.step === 'review' || (direct && form.importReady))
  const visibleCandidates = showCandidates
    ? (form.preview?.candidates ?? []).filter(
        (candidate) => filter === 'all' || candidate.kind === filter,
      )
    : []
  const importableIds = visibleCandidates
    .filter(
      (candidate) =>
        candidate.availability !== 'unsupported' &&
        (candidate.duplicate !== 'existing' || form.reuseExisting),
    )
    .map((candidate) => candidate.id)
  const allVisibleSelected =
    importableIds.length > 0 &&
    importableIds.every((candidateId) => form.selected.includes(candidateId))
  const partiallySelected =
    !allVisibleSelected && importableIds.some((candidateId) => form.selected.includes(candidateId))
  const willImport = direct || form.step === 'review'
  const addDisabled = form.busy || form.blocked || !form.importReady || !form.selected.length
  const submitDisabled = willImport
    ? addDisabled || Boolean(target && form.selectionError)
    : form.busy || !form.sourceIds.length

  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0)
    const focus = form.step === 'done' ? doneButton.current : title.current
    focus?.focus({ preventScroll: true })
  }, [form.step])

  useLayoutEffect(() => {
    if (form.error) body.current?.scrollTo(0, 0)
  }, [form.error])

  return (
    <dialog
      ref={dialog}
      className="plugin-dialog tool-import-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={committing ? `${id}-saving` : undefined}
      closedby={committing ? 'none' : 'closerequest'}
      onClose={close}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing)
          return
        const hint = event.currentTarget.querySelector<HTMLElement>('[popover="hint"]:popover-open')
        if (!hint) return
        event.preventDefault()
        event.stopPropagation()
        hint.hidePopover()
      }}
      onCancel={(event) => {
        if (committing) event.preventDefault()
      }}
    >
      <header className="plugin-dialog-header">
        <h2 id={`${id}-title`} ref={title} tabIndex={-1}>
          Import from tools
        </h2>
        {!done && !form.selectionPending && (
          <label className="tool-import-select-all">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              disabled={form.busy || importableIds.length === 0}
              ref={(checkbox) => {
                if (checkbox) checkbox.indeterminate = partiallySelected
              }}
              onChange={(event) => form.selectCandidates(importableIds, event.target.checked)}
            />
            {!showCandidates || filter === 'all' ? 'Select all' : 'Select all shown'}
          </label>
        )}
      </header>
      <div className="plugin-dialog-body" ref={body}>
        {form.error && (
          <p className="error" role="alert">
            {form.error}
          </p>
        )}
        {direct && !form.busy && !form.importReady && form.sourceIds.length > 0 && form.error && (
          <button type="button" className="text-link" onClick={form.scan}>
            Retry reading sources
          </button>
        )}
        {form.selectionError && (
          <p className="warning" role="status">
            {form.selectionError}
          </p>
        )}
        {form.blocked && !done && (
          <p className="warning">Resolve global settings errors before importing.</p>
        )}
        <form
          id={`${id}-form`}
          method="post"
          onSubmit={(event) => {
            event.preventDefault()
            if (submitDisabled) return
            if (willImport) form.commit(Boolean(target))
            else form.scan()
          }}
        >
          {showSources && <ToolImportSources id={id} form={form} />}
          {showCandidates && (
            <ToolImportReview
              form={form}
              visibleCandidates={visibleCandidates}
              filter={filter}
              setFilter={setFilter}
              direct={direct}
            />
          )}
          {done && (
            <section className="tool-import-result" aria-labelledby={`${id}-result`}>
              <Check size={28} aria-hidden="true" />
              <h3 id={`${id}-result`}>
                {importedCount} {importedCount === 1 ? 'item' : 'items'} imported
              </h3>
              {!!results?.skipped.length && (
                <p className="muted">{results.skipped.length} already in the library.</p>
              )}
            </section>
          )}
        </form>
        {(reading || form.operation === 'discover') && (
          <p className="muted" role="status">
            {reading ? 'Reading selected sources...' : 'Finding local sources...'}
          </p>
        )}
      </div>
      <footer className="plugin-dialog-footer">
        {committing && (
          <div className="tool-import-progress">
            <p id={`${id}-saving`} className="muted" role="status">
              {(results?.imported.length ?? 0) + (results?.skipped.length ?? 0)} /{' '}
              {results?.total ?? form.selected.length} items processed
            </p>
            <progress
              aria-label="Import progress"
              max={results?.total || form.selected.length}
              value={(results?.imported.length ?? 0) + (results?.skipped.length ?? 0)}
            />
          </div>
        )}
        {target?.draft && willImport && !committing && !form.selectionPending && (
          <p className="muted">
            Items are added to the library. Selections take effect after {target.draft.saveLabel}.
          </p>
        )}
        <div className="actions">
          {form.step === 'review' && !form.selectionPending && (
            <button
              type="button"
              className="tool-import-back"
              disabled={form.busy}
              onClick={() => form.setStep('sources')}
            >
              <ArrowLeft size={14} aria-hidden="true" /> Back to sources
            </button>
          )}
          {!done && (
            <button
              type="button"
              disabled={committing}
              onClick={() => dialog.current?.requestClose()}
            >
              {form.selectionPending ? 'Close' : 'Cancel'}
            </button>
          )}
          {target && willImport && !form.selectionPending && (
            <button type="button" disabled={addDisabled} onClick={() => form.commit(false)}>
              Add to library only
            </button>
          )}
          {done ? (
            <button
              type="button"
              ref={doneButton}
              className="primary"
              aria-describedby={`${id}-result`}
              onClick={() => dialog.current?.close()}
            >
              Done
            </button>
          ) : (
            <button type="submit" form={`${id}-form`} className="primary" disabled={submitDisabled}>
              {committing
                ? 'Importing...'
                : !willImport
                  ? reading
                    ? 'Reading...'
                    : 'Review items'
                  : form.selectionPending
                    ? 'Retry selection'
                    : target?.draft
                      ? 'Import and select in draft'
                      : target
                        ? `Import and enable for ${targetName}`
                        : `Import ${form.selected.length} ${form.selected.length === 1 ? 'item' : 'items'}`}
            </button>
          )}
        </div>
      </footer>
    </dialog>
  )
}
