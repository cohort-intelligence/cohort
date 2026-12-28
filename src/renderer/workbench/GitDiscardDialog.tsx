import { useId, useRef } from 'react'
import type { GitChange } from '../../shared/git-diffs'
import { useNativeDialog } from '../components/useNativeDialog'

export function GitDiscardDialog({
  files,
  disabled,
  close,
  confirm,
}: {
  files: GitChange[]
  disabled: boolean
  close(): void
  confirm(): void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const dialog = useNativeDialog(cancel)
  const id = useId()
  const trash = document.documentElement.dataset.platform === 'win32' ? 'Recycle Bin' : 'Trash'
  const untracked = files.filter((file) => file.status === '?')
  const tracked = files.filter((file) => file.status !== '?')
  const list = (items: GitChange[]) => (
    <ul>
      {items.map((file) => (
        <li key={file.path}>{file.path}</li>
      ))}
    </ul>
  )
  return (
    <dialog
      ref={dialog}
      className="plugin-dialog git-remote-dialog"
      aria-labelledby={id}
      onClose={close}
    >
      <header className="plugin-dialog-header">
        <h2 id={id}>Discard Changes?</h2>
      </header>
      <div className="plugin-dialog-body git-remote-dialog-body git-discard-body">
        {tracked.length > 0 && (
          <>
            <strong>
              Restore {tracked.length} tracked {tracked.length === 1 ? 'file' : 'files'}
            </strong>
            <p>Unstaged edits will be lost. Staged changes will be kept.</p>
            {list(tracked)}
          </>
        )}
        {untracked.length > 0 && (
          <>
            <strong>
              Move {untracked.length} untracked {untracked.length === 1 ? 'file' : 'files'} to the{' '}
              {trash}
            </strong>
            {list(untracked)}
          </>
        )}
      </div>
      <footer className="plugin-dialog-footer">
        <button ref={cancel} onClick={close}>
          Cancel
        </button>
        <button className="primary" disabled={disabled} onClick={confirm}>
          {tracked.length ? 'Discard Changes' : `Move to ${trash}`}
        </button>
      </footer>
    </dialog>
  )
}
