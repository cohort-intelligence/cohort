import { useId, useRef } from 'react'
import type { Workbench } from './useWorkbench'
import { useNativeDialog } from '../components/useNativeDialog'

export function TerminalCloseDialog({ workbench }: { workbench: Workbench }) {
  const cancel = useRef<HTMLButtonElement>(null)
  const dialog = useNativeDialog(cancel)
  const id = useId()
  const request = workbench.closeRequest
  if (!request) return null
  return (
    <dialog
      ref={dialog}
      className="workbench-close-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        workbench.cancelClose()
      }}
    >
      <h2 id={id}>{request.intent === 'restart' ? 'Restart Terminal?' : 'Close Terminal?'}</h2>
      <p>The shell and its child processes will be stopped. Terminal output is not saved.</p>
      <p className="muted workbench-directory">Started in {request.terminal.context.directory}</p>
      {workbench.closeError && (
        <p className="error" role="alert">
          {workbench.closeError}
        </p>
      )}
      <div className="workbench-dialog-actions">
        <button ref={cancel} disabled={workbench.closeBusy} onClick={workbench.cancelClose}>
          Keep running
        </button>
        <button
          className="primary"
          disabled={workbench.closeBusy}
          onClick={() => void workbench.confirmClose()}
        >
          {workbench.closeBusy
            ? 'Stopping...'
            : request.intent === 'restart'
              ? 'Stop and restart'
              : 'Stop and close'}
        </button>
      </div>
    </dialog>
  )
}
