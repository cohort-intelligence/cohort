import { usePluginImport } from './usePluginImport'
import { renderPluginImportSource } from './PluginImportSource'
import { renderPluginImportPreviews } from './PluginImportPreviews'
import { usePluginLibrary, type PluginDialogOptions } from './PluginLibraryContext'
import { useId } from 'react'
import { ArrowLeft, Download, Plus } from 'lucide-react'
import { type WorkspaceSnapshot } from '../../shared/contracts'
import type { PluginProposal } from '../../shared/conversation-plugins'

import type { PluginImportTarget } from './plugin-import-target'
import { useNativeDialog } from '../components/useNativeDialog'
import { ConversationPluginPanel } from './ConversationPluginPanel'
import { SkillCollectionReview } from './SkillCollectionReview'

import './plugins.css'

interface Props {
  type: 'skill' | 'mcp'
  target?: PluginImportTarget
  mode?: PluginDialogOptions['mode']
  configure?: PluginDialogOptions['configure']
  setup?: { id: string; proposal: PluginProposal; panelId: string }
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  close(): void
}

export function AddPluginDialog({
  type,
  target,
  mode,
  configure,
  setup,
  snapshot,
  updateSnapshot,
  close,
}: Props) {
  const id = useId()
  const dialog = useNativeDialog()
  const library = usePluginLibrary()
  const direct = mode === 'chat'
  const dismiss = setup ? close : () => dialog.current?.close()
  const form = usePluginImport({
    type,
    target,
    setup,
    direct,
    snapshot,
    updateSnapshot,
    added: dismiss,
  })
  const {
    error,
    batch,
    availableCount,
    verifiedCount,
    libraryError,
    setError,
    preview,
    setPreview,
    setNeedsRefresh,
    notice,
    setNotice,
    selected,
    setSelected,
    setDrafts,
    project,
    member,
    ready,
    canAdd,
    sourceError,
    checked,
    imported,
    targetError,
    blocked,
    busy,
    prepare,
    add,
  } = form
  const sourceForm = `${id}-source-form`
  const directSkill = direct && type === 'skill' && !setup
  const addDisabled = busy || blocked || (!imported && !canAdd)
  const enableDisabled =
    addDisabled || Boolean(target && (targetError || (!target.draft && !imported && !checked)))
  const batchAddLabel = `Add ${selected.length === availableCount && availableCount > 1 ? 'all ' : ''}${selected.length} ${
    type === 'skill'
      ? selected.length === 1
        ? 'Skill'
        : 'Skills'
      : selected.length === 1
        ? 'MCP service'
        : 'MCP services'
  }`

  const requestClose = () => {
    if (!setup) dialog.current?.requestClose()
    else if (busy) setError('Wait for the current operation to finish before closing.')
    else dismiss()
  }

  const content = (
    <>
      <header className="plugin-dialog-header">
        <div>
          {((!direct && !batch) || imported) && (
            <span className="eyebrow">
              {imported
                ? 'Saved to library'
                : ready
                  ? 'Preview and configure'
                  : setup
                    ? 'Conversation setup'
                    : 'Add a capability'}
            </span>
          )}
          <h2 id={`${id}-title`}>
            {batch
              ? type === 'skill'
                ? 'Add Skill collection'
                : 'Add MCP services'
              : type === 'skill'
                ? 'Add Skill'
                : 'Add tools'}
          </h2>
          {directSkill && member && (
            <div className="muted plugin-target">
              {member.name}
              {project && ` · ${project.name}`}
            </div>
          )}
        </div>
      </header>
      <div className="plugin-dialog-body">
        {type === 'mcp' && (
          <p className="muted">
            {batch
              ? target && selected.length > 0 && !checked && !imported
                ? 'Check each selected service before enabling. Tool approvals stay separate.'
                : 'Adding services does not approve their tools.'
              : 'Adding a service does not approve its tools.'}
          </p>
        )}
        {imported ? (
          <p role="status">
            {batch
              ? 'These capabilities are in the library. Retry enabling them without importing again.'
              : 'The capability is in the library. You can retry enabling it without importing again.'}
          </p>
        ) : batch ? (
          <fieldset className="plugin-form" disabled={busy}>
            {type === 'skill' ? (
              ready ? (
                <>
                  {form.needsRefresh && (
                    <button type="button" onClick={() => prepare(true)}>
                      Refresh preview
                    </button>
                  )}
                  <SkillCollectionReview form={form} />
                </>
              ) : (
                <>
                  <code className="conversation-plugin-source">{form.value}</code>
                  {error ? (
                    <button type="button" onClick={() => prepare()}>
                      Retry reading source
                    </button>
                  ) : (
                    <p className="muted" role="status">
                      Reading Skill collection...
                    </p>
                  )}
                </>
              )
            ) : (
              <>
                <div className="plugin-preview-toolbar">
                  <span className="muted" role="status">
                    {selected.length}/{availableCount} selected / {verifiedCount} verified
                  </span>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() =>
                      setSelected(
                        selected.length === availableCount
                          ? []
                          : form.drafts.map(({ plugin }) => plugin.id),
                      )
                    }
                  >
                    {selected.length === availableCount ? 'Clear' : 'Select all'}
                  </button>
                </div>
                <div className="plugin-preview-list mcp-batch-list">
                  {renderPluginImportPreviews({ type, form })}
                </div>
              </>
            )}
          </fieldset>
        ) : direct || !ready ? (
          <>
            <form
              id={sourceForm}
              onSubmit={(event) => {
                event.preventDefault()
                if (!direct) prepare()
                else if (!enableDisabled) add(Boolean(target))
              }}
            >
              <fieldset className="plugin-form" disabled={busy || Boolean(imported)}>
                {renderPluginImportSource({ id, type, form, direct })}
                {direct ? (
                  sourceError ? (
                    <p className="error" role="alert">
                      {sourceError}
                    </p>
                  ) : type === 'mcp' && ready ? (
                    <div className="plugin-preview-list">
                      {renderPluginImportPreviews({ type, form, inline: true })}
                    </div>
                  ) : null
                ) : (
                  <button type="submit" className="primary" disabled={busy}>
                    {busy
                      ? 'Reading source...'
                      : type === 'skill'
                        ? 'Preview Skills'
                        : 'Preview tool services'}
                  </button>
                )}
              </fieldset>
            </form>
            {!setup && (
              <div className="plugin-import-shortcut">
                <button
                  type="button"
                  disabled={busy || Boolean(imported)}
                  onClick={() => library.importFromTools(target, { mode, kind: type, configure })}
                >
                  <Download size={15} aria-hidden="true" /> Import from tools…
                </button>
              </div>
            )}
          </>
        ) : (
          <fieldset className="plugin-form" disabled={busy || Boolean(imported)}>
            <div className="plugin-preview-toolbar">
              <div className="actions">
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setPreview(null)
                    setNeedsRefresh(false)
                    setNotice(null)
                    setDrafts([])
                    setError(null)
                  }}
                >
                  <ArrowLeft size={13} aria-hidden="true" /> Change source
                </button>
                {type === 'skill' && (
                  <button type="button" onClick={() => prepare(true)}>
                    Refresh preview
                  </button>
                )}
              </div>
              {type === 'skill' && preview && (
                <div className="plugin-selection-summary">
                  <span className="muted">
                    {selected.length}/{preview.skills.length} selected
                  </span>
                  {preview.skills.length > 1 && (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() =>
                        setSelected(
                          selected.length === preview.skills.length
                            ? []
                            : preview.skills.map((skill) => skill.id),
                        )
                      }
                    >
                      {selected.length === preview.skills.length ? 'Clear' : 'Select all'}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="plugin-preview-list">{renderPluginImportPreviews({ type, form })}</div>
          </fieldset>
        )}
        {targetError && (
          <p className="warning" role="status">
            {targetError}
          </p>
        )}
        {!imported && libraryError && (
          <p className="warning" role="status">
            {libraryError}
          </p>
        )}
        {blocked && (
          <p className="warning" role="status">
            {snapshot.settings?.globalError}
          </p>
        )}
        {((type === 'skill' && ready && notice) || error) && (
          <div className="plugin-dialog-feedback">
            {type === 'skill' && ready && notice && (
              <p className="muted" role="status" aria-live="polite">
                {notice}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
      <footer className="plugin-dialog-footer">
        {!directSkill && (
          <p className="muted">
            {target && member
              ? target.draft
                ? `Editing the draft for ${member.name.trim() || 'this Agent'}. Resources go into the library now; selections wait for ${target.draft.saveLabel}.`
                : `For ${member.name} in ${project!.name}`
              : batch
                ? 'Global library'
                : 'Adds to the global library only. Select capabilities separately for each Agent.'}
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={busy} onClick={requestClose}>
            Cancel
          </button>
          {(direct || ready || imported) && (
            <>
              {target && !imported && (
                <button
                  type="button"
                  className={batch && enableDisabled ? 'primary' : undefined}
                  disabled={addDisabled}
                  onClick={() => add(false)}
                >
                  {batch && enableDisabled ? `${batchAddLabel} to library` : 'Add to library only'}
                </button>
              )}
              <button
                type={direct && !imported ? 'submit' : 'button'}
                form={direct && !imported ? sourceForm : undefined}
                className={batch && target && enableDisabled && !imported ? undefined : 'primary'}
                disabled={enableDisabled}
                onClick={direct && !imported ? undefined : () => add(Boolean(target))}
              >
                <Plus size={14} aria-hidden="true" />
                {busy
                  ? 'Working...'
                  : imported && target
                    ? setup
                      ? 'Retry enabling'
                      : 'Retry selection'
                    : target?.draft
                      ? 'Add and select in draft'
                      : directSkill && target
                        ? 'Add and enable'
                        : target
                          ? `${batch && type === 'skill' ? batchAddLabel : 'Add'} and enable for ${member?.name ?? 'Agent'}`
                          : batch
                            ? batchAddLabel
                            : 'Add to library'}
              </button>
            </>
          )}
        </div>
      </footer>
    </>
  )

  return setup ? (
    <ConversationPluginPanel id={setup.panelId} titleId={`${id}-title`} requestClose={requestClose}>
      {content}
    </ConversationPluginPanel>
  ) : (
    <dialog
      ref={dialog}
      className={`plugin-dialog${direct ? ' plugin-dialog-direct' : ''}`}
      aria-labelledby={`${id}-title`}
      closedby={busy ? 'none' : 'closerequest'}
      onClose={close}
      onCancel={(event) => {
        if (busy) {
          event.preventDefault()
          setError('Wait for the current operation to finish before closing.')
        }
      }}
    >
      {content}
    </dialog>
  )
}
