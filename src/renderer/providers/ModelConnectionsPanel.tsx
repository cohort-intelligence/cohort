import { Copy, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { nativeModelConnection, type ModelConnection } from '../../shared/model-connections'
import { MODEL_PROVIDER, type NativeModelProviderKind } from '../../shared/model-provider'
import { CONNECTION_STATUS } from '../../shared/runtime-values'
import { ProviderConnectionRow } from './ProviderConnectionRow'
import { ProviderLogo } from './ProviderLogo'

const BUILT_IN_ACCOUNTS = [
  MODEL_PROVIDER.codex,
  MODEL_PROVIDER.claudeCode,
  MODEL_PROVIDER.gemini,
  MODEL_PROVIDER.copilot,
  MODEL_PROVIDER.cursor,
] as const

interface Props {
  connections: ModelConnection[]
  running: boolean
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  busy: boolean
  checkingAccounts: boolean
  checkError: string | null
  checkAccounts(): void
  run(action: () => Promise<void>): void
}

function SignOutConfirmation({
  provider,
  name,
  blocked,
  close,
}: {
  name: string
  provider: NativeModelProviderKind
  blocked: boolean
  close(confirmed: boolean): void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])
  return (
    <dialog
      ref={dialogRef}
      className="modal model-sign-out-dialog"
      aria-labelledby="model-sign-out-title"
      aria-describedby="model-sign-out-description"
      closedby="closerequest"
      onClose={(event) => {
        const confirmed = event.currentTarget.returnValue === 'sign-out'
        event.currentTarget.returnValue = ''
        close(confirmed)
      }}
    >
      <h2 id="model-sign-out-title">Sign out of {name}?</h2>
      <p id="model-sign-out-description">
        {provider === MODEL_PROVIDER.cursor
          ? 'This removes the key from cohort. To revoke it, open API Keys in your Cursor dashboard.'
          : 'This also signs out the native CLI account. Saved Providers and Teams stay unchanged.'}
      </p>
      <form method="dialog" className="actions modal-actions">
        <button type="submit" value="cancel" autoFocus>
          Cancel
        </button>
        <button type="submit" value="sign-out" disabled={blocked}>
          Sign out
        </button>
      </form>
    </dialog>
  )
}

export function ModelConnectionsPanel({
  connections,
  running,
  updateSnapshot,
  busy,
  checkingAccounts,
  checkError,
  checkAccounts,
  run,
}: Props) {
  const [signOut, setSignOut] = useState<{
    provider: NativeModelProviderKind
    name: string
  } | null>(null)
  const [signingOut, setSigningOut] = useState<NativeModelProviderKind | null>(null)
  const accounts = BUILT_IN_ACCOUNTS.map((provider) => ({
    provider,
    connection: nativeModelConnection(connections, provider),
  }))
  const checking = accounts.some(
    ({ connection }) => connection.status === CONNECTION_STATUS.connecting && !connection.signingIn,
  )
  return (
    <section
      className="model-connections provider-section"
      aria-labelledby="built-in-accounts-title"
    >
      <div className="section-heading provider-section-heading">
        <h3 id="built-in-accounts-title">Built-in accounts</h3>
        <button type="button" disabled={busy || checking} onClick={checkAccounts}>
          <RefreshCw size={14} aria-hidden="true" /> Check accounts
        </button>
      </div>
      {checkingAccounts && (
        <p className="muted" role="status">
          Checking accounts...
        </p>
      )}
      {checkError && (
        <p className="error provider-row-error" role="alert">
          {checkError}
        </p>
      )}
      <ul className="provider-list" role="list">
        {accounts.map(({ provider, connection }) => {
          const pending = connection.status === CONNECTION_STATUS.connecting
          const code = connection.login?.userCode
          const url = connection.login?.url
          return (
            <li className="model-account" key={connection.id}>
              <ProviderConnectionRow
                name={connection.name}
                logo={<ProviderLogo provider={provider} />}
                connection={connection}
                activity={signingOut === provider ? 'Signing out...' : undefined}
                actions={
                  connection.signingIn ? (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Cancel ${connection.name} sign-in`}
                      onClick={() =>
                        run(async () =>
                          updateSnapshot(await window.cohort.cancelModelLogin(provider)),
                        )
                      }
                    >
                      Cancel sign-in
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || pending || running}
                      aria-label={
                        connection.authenticated
                          ? `Sign out of ${connection.name}`
                          : `Sign in to ${connection.name}`
                      }
                      onClick={() => {
                        if (connection.authenticated)
                          setSignOut({ provider, name: connection.name })
                        else
                          run(async () =>
                            updateSnapshot(await window.cohort.startModelLogin(provider)),
                          )
                      }}
                    >
                      {connection.authenticated ? 'Sign out' : 'Sign in'}
                    </button>
                  )
                }
              >
                {(code || url) && (
                  <div className="model-login-hint">
                    {code && (
                      <>
                        <code>{code}</code>
                        <button
                          type="button"
                          aria-label={`Copy ${connection.name} sign-in code`}
                          disabled={busy}
                          onClick={() => run(() => window.cohort.copy(code))}
                        >
                          <Copy size={14} aria-hidden="true" /> Copy code
                        </button>
                      </>
                    )}
                    {url && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => window.cohort.openExternal(url))}
                      >
                        Open sign-in page
                      </button>
                    )}
                  </div>
                )}
              </ProviderConnectionRow>
            </li>
          )
        })}
      </ul>
      {signOut && (
        <SignOutConfirmation
          provider={signOut.provider}
          name={signOut.name}
          blocked={busy || running}
          close={(confirmed) => {
            setSignOut(null)
            if (!confirmed) return
            const provider = signOut.provider
            setSigningOut(provider)
            run(async () => {
              try {
                updateSnapshot(await window.cohort.signOutModel(provider))
              } finally {
                setSigningOut(null)
              }
            })
          }}
        />
      )}
    </section>
  )
}
