import { ToolImportSources } from './ToolImportSources'
import { ToolImportReview } from './ToolImportReview'
import { filterCandidates, initialFilters } from './tool-import-filters'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Check } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { pluginEnvironmentNames } from '../../shared/plugin-library'
import type { ToolImportCandidate } from '../../shared/tool-import'
import { useToolImport } from './useToolImport'
import { useNativeDialog } from '../components/useNativeDialog'
import './plugins.css'
import { pluginTargetState, type PluginImportTarget } from './plugin-import-target'
import type { PluginDialogOptions } from './PluginLibraryContext'

interface Props {
  projectId?: string
  kind?: ToolImportCandidate['kind']
  configure?: PluginDialogOptions['configure']
  target?: PluginImportTarget
  mode?: PluginDialogOptions['mode']
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  reportError(error: unknown): void
  close(restoreFocus?: boolean): void
}

function counts(items: { kind: ToolImportCandidate['kind'] }[]) {
  const skills = items.filter((item) => item.kind === 'skill').length
  const servers = items.length - skills
  return `${skills} ${skills === 1 ? 'Skill' : 'Skills'} · ${servers} MCP ${servers === 1 ? 'server' : 'servers'}`
}

export function ImportFromToolsDialog({
  projectId,
  kind,
  configure,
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
    kind,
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
  const [filters, setFilters] = useState(initialFilters)
  const [selectedOnly, setSelectedOnly] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const committing = form.operation === 'commit'
  const reading = form.operation === 'scan'
  const results = form.progress
  const importedCount = results?.imported.length ?? 0
  const done = form.step === 'done'
  const showSources = form.step === 'sources' && !form.selectionPending
  const showCandidates =
    !form.selectionPending && (form.step === 'review' || (direct && form.importReady))
  const candidates = showCandidates ? (form.preview?.candidates ?? []) : []
  const selected = candidates.filter((candidate) => form.selected.includes(candidate.id))
  const visibleCandidates = selectedOnly ? selected : filterCandidates(candidates, filters)
  const hiddenCount =
    selected.length -
    visibleCandidates.filter((candidate) => form.selected.includes(candidate.id)).length
  const filtered =
    selectedOnly ||
    filters.type !== 'all' ||
    filters.source ||
    filters.status ||
    filters.query.trim()
  const needsConfiguration = done
    ? (results?.imported ?? []).flatMap(({ pluginId }) => {
        const plugin = snapshot.settings?.global.plugins.find(
          (entry) => entry.plugin.id === pluginId,
        )?.plugin
        return plugin?.type === 'mcp' &&
          snapshot.pluginChecks?.some(
            (check) => check.id === pluginId && check.status === 'configuration-required',
          )
          ? [plugin]
          : []
      })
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
      onClose={() => close()}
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
          {kind === 'skill'
            ? 'Import Skills'
            : kind === 'mcp'
              ? 'Import MCP Servers'
              : 'Import from tools'}
        </h2>
        {targetName && <span className="muted tool-import-context">{targetName}</span>}
        {candidates.length > 0 && (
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
            {filtered ? 'Select all shown' : 'Select all'}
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
          aria-labelledby={`${id}-title`}
          method="post"
          onSubmit={(event) => {
            event.preventDefault()
            if (submitDisabled) return
            if (willImport) form.commit(Boolean(target))
            else form.scan()
          }}
        >
          {showSources && direct && showCandidates && (
            <button
              type="button"
              className="text-link"
              aria-expanded={!collapsed}
              aria-controls={`${id}-sources`}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? 'Show sources' : 'Hide sources'} · {form.sourceIds.length} selected
            </button>
          )}
          {showSources && (
            <div id={`${id}-sources`} hidden={direct && showCandidates && collapsed}>
              <ToolImportSources id={id} form={form} />
            </div>
          )}
          {showCandidates && (
            <ToolImportReview
              form={form}
              visibleCandidates={visibleCandidates}
              filters={filters}
              setFilters={setFilters}
              selectedOnly={selectedOnly}
              direct={direct}
            />
          )}
          {done && (
            <section className="tool-import-result" aria-labelledby={`${id}-result`}>
              <Check size={28} aria-hidden="true" />
              <h3 id={`${id}-result`}>
                {importedCount} {importedCount === 1 ? 'item' : 'items'} imported
              </h3>
              <p className="muted">
                {counts(results?.imported ?? [])} · {results?.skipped.length ?? 0} skipped
              </p>
              {needsConfiguration.length > 0 && (
                <>
                  <strong>Needs configuration ({needsConfiguration.length})</strong>
                  {needsConfiguration.map((plugin) => (
                    <p key={plugin.id}>
                      <bdi>{plugin.name}</bdi>{' '}
                      {configure && pluginEnvironmentNames(plugin).length > 0 && (
                        <button
                          type="button"
                          className="text-link"
                          aria-label={`Configure ${plugin.name}`}
                          onClick={() => {
                            close(false)
                            configure(plugin)
                          }}
                        >
                          Configure
                        </button>
                      )}
                    </p>
                  ))}
                </>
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
        {showSources && !direct && (
          <p className="muted" role="status">
            {form.sourceIds.length} {form.sourceIds.length === 1 ? 'source' : 'sources'} selected
          </p>
        )}
        {candidates.length > 0 && !committing && (
          <div className="tool-import-toolbar">
            <span role="status" className="muted">
              {kind ? `${selected.length} selected` : `${counts(selected)} selected`}
              {hiddenCount > 0 && ` · ${hiddenCount} hidden by filters`}
            </span>
            <button
              type="button"
              className="text-link"
              onClick={() => {
                setSelectedOnly(!selectedOnly)
                if (direct) setCollapsed(true)
                body.current?.scrollTo(0, 0)
              }}
            >
              {selectedOnly ? 'Back to results' : 'View selected'}
            </button>
          </div>
        )}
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
