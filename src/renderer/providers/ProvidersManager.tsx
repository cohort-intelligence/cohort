import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { modelConnectionsFor, providerModelConnection } from '../../shared/model-connections'
import { providerLabel } from '../../shared/provider-runtime'
import { useAsyncAction } from '../components/useAsyncAction'
import { ModelConnectionsPanel } from './ModelConnectionsPanel'
import { ProviderConnectionEditor } from './ProviderConnectionEditor'
import { ProviderConnectionRow } from './ProviderConnectionRow'
import { useProviderModels } from './ProviderContext'
import { safeProviderError } from './provider-settings'
import './providers.css'

interface Props {
  open: boolean
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  busyChanged(busy: boolean): void
}

export function ProvidersManager({ open, snapshot, updateSnapshot, busyChanged }: Props) {
  const profiles = snapshot.providers ?? []
  const connections = modelConnectionsFor(snapshot.connection, snapshot.modelConnections)
  const { refresh } = useProviderModels()
  const [editing, setEditing] = useState<'new' | { id: string } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [checking, setChecking] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const id = useId()
  const add = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const restore = useRef(false)
  const errorSummary = useRef<HTMLParagraphElement>(null)
  const { busy, execute } = useAsyncAction({
    busyChanged,
    onStart: () => setError(null),
    onError: (failure) => setError(safeProviderError(failure)),
  })
  const accounts = useAsyncAction({
    onStart: () => setAccountError(null),
    onError: (failure) => setAccountError(safeProviderError(failure)),
  })
  const endEdit = () => {
    restore.current = true
    setEditing(null)
    setRemoving(null)
  }
  useLayoutEffect(() => {
    if (!open || !restore.current || saving || busy) return
    restore.current = false
    const target = trigger.current
    if (target?.isConnected) target.focus()
    else add.current?.focus()
  })
  useLayoutEffect(() => {
    if (open && error) errorSummary.current?.focus()
  }, [open, error])
  const locked = busy || saving
  return (
    <section className="providers-settings" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Providers</h2>
      {error && (
        <p className="error provider-row-error" role="alert" ref={errorSummary} tabIndex={-1}>
          {error}
        </p>
      )}
      <ModelConnectionsPanel
        connections={connections}
        running={Boolean(snapshot.agentRuns?.length)}
        updateSnapshot={updateSnapshot}
        busy={locked || accounts.busy}
        checkingAccounts={accounts.busy}
        checkError={accountError}
        checkAccounts={() => {
          void accounts.execute(async () =>
            updateSnapshot(await window.cohort.checkModelConnections()),
          )
        }}
        run={(action) => void execute(action)}
      />
      <section
        className="provider-section provider-custom-connections"
        aria-labelledby={`${id}-custom`}
      >
        <div className="section-heading provider-section-heading">
          <h3 id={`${id}-custom`}>Custom connections</h3>
          <button
            ref={add}
            type="button"
            className="primary"
            disabled={locked || editing !== null}
            onClick={(event) => {
              trigger.current = event.currentTarget
              setRemoving(null)
              setEditing('new')
            }}
          >
            <Plus size={14} aria-hidden="true" /> New custom connection
          </button>
        </div>
        {editing === 'new' && (
          <ProviderConnectionEditor
            visible={open}
            cancel={endEdit}
            saved={endEdit}
            updateSnapshot={updateSnapshot}
            busyChanged={(value) => {
              setSaving(value)
              busyChanged(value)
            }}
          />
        )}
        {!profiles.length && editing !== 'new' && (
          <p className="muted provider-empty">No custom connections yet.</p>
        )}
        {profiles.length > 0 && (
          <ul className="provider-list" role="list">
            {profiles.map((profile) => {
              const reference = { type: 'profile', id: profile.id } as const
              const connection = providerModelConnection(reference, profiles, connections)
              const expanded = typeof editing === 'object' && editing?.id === profile.id
              const count = profile.environmentNames.length
              return (
                <li key={profile.id} data-editing={expanded || undefined}>
                  <ProviderConnectionRow
                    name={profile.name}
                    detail={`${providerLabel(profile.provider)} · ${count} saved variable${count === 1 ? '' : 's'}`}
                    connection={connection}
                    activity={checking === profile.id ? 'Checking...' : undefined}
                    actions={
                      <>
                        <button
                          type="button"
                          disabled={
                            locked || checking !== null || connection?.status === 'connecting'
                          }
                          aria-label={`Check ${profile.name}`}
                          title="Check model catalogue"
                          onClick={async () => {
                            setError(null)
                            setChecking(profile.id)
                            try {
                              await refresh(reference)
                            } catch (failure) {
                              setError(safeProviderError(failure))
                            } finally {
                              setChecking(null)
                            }
                          }}
                        >
                          Check
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          disabled={locked || editing !== null}
                          aria-label={`Edit ${profile.name}`}
                          title="Edit connection"
                          onClick={(event) => {
                            trigger.current = event.currentTarget
                            setRemoving(null)
                            setEditing({ id: profile.id })
                          }}
                        >
                          <Pencil size={16} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          disabled={locked || editing !== null}
                          aria-label={`Remove ${profile.name}`}
                          title="Remove connection"
                          onClick={(event) => {
                            trigger.current = event.currentTarget
                            setRemoving(profile.id)
                          }}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </>
                    }
                  />
                  {expanded && (
                    <ProviderConnectionEditor
                      profile={profile}
                      saved={endEdit}
                      cancel={endEdit}
                      visible={open}
                      updateSnapshot={updateSnapshot}
                      busyChanged={(value) => {
                        setSaving(value)
                        busyChanged(value)
                      }}
                    />
                  )}
                  {open && removing === profile.id && (
                    <div className="provider-remove-confirm">
                      <p>
                        Remove {profile.name} and its saved environment? Agents using it must be
                        changed first.
                      </p>
                      <div className="actions">
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() =>
                            void execute(async () => {
                              updateSnapshot(
                                await window.cohort.command({
                                  type: COMMAND.removeProvider,
                                  id: profile.id,
                                }),
                              )
                              endEdit()
                            })
                          }
                        >
                          Remove connection
                        </button>
                        <button type="button" disabled={locked} onClick={endEdit}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </section>
  )
}
