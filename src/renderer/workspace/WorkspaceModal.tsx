import { DISCUSSION_LIMITS } from '../../shared/conversation-values'
import type { WorkspaceModal as Modal } from './modal-commands'

interface Props {
  modal: Modal
  error: string | null
  pending: boolean
  change(modal: Modal | null): void
  submit(): Promise<void>
}

export function WorkspaceModal({ modal, error, pending, change, submit }: Props) {
  const title =
    modal.kind === 'rename'
      ? 'Rename discussion'
      : modal.kind === 'archive'
        ? 'Archive discussion'
        : modal.kind === 'delete-discussion'
          ? 'Delete discussion'
          : 'Remove Agent'
  const invalid = modal.kind === 'rename' && !modal.title.trim()
  const confirmLabel = pending
    ? 'Working...'
    : modal.kind === 'archive'
      ? 'Archive'
      : modal.kind === 'delete-discussion'
        ? 'Delete'
        : modal.kind === 'remove-agent'
          ? 'Remove'
          : 'Save'
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !pending && !event.nativeEvent.isComposing) {
          event.preventDefault()
          change(null)
        }
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) change(null)
      }}
    >
      <section className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="section-heading">
          <h2>{title}</h2>
        </div>
        {modal.kind === 'rename' ? (
          <label className="field">
            Topic title
            <input
              autoFocus
              aria-label="Topic title"
              maxLength={DISCUSSION_LIMITS.title}
              value={modal.title}
              onChange={(event) => change({ ...modal, title: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && modal.title.trim())
                  void submit()
              }}
            />
          </label>
        ) : modal.kind === 'archive' ? (
          <p>
            Archive this discussion and retain its messages and execution evidence. Stop active work
            before archiving.
          </p>
        ) : modal.kind === 'delete-discussion' ? (
          <p>
            Permanently delete <strong>{modal.title}</strong> and its saved session data (history,
            attachments, tool outputs and approvals)? This cannot be undone. Stop active work before
            deleting.
          </p>
        ) : (
          <p>
            Remove <strong>{modal.name}</strong> from this Project Team? Existing discussion history
            and execution evidence stay available. Stop active project work before changing the
            Team.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions modal-actions">
          <button disabled={pending} onClick={() => change(null)}>
            Cancel
          </button>
          <button className="primary" disabled={pending || invalid} onClick={() => void submit()}>
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  )
}
