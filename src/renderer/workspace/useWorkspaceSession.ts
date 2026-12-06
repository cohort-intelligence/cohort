import { useCallback, useEffect, useRef, useState } from 'react'
import {
  errorMessage,
  type DesktopBridge,
  type WorkspaceCommand,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import { CONNECTION_STATUS } from '../../shared/runtime-values'
import { COMMAND } from '../../shared/command-types'
import { reconcileSnapshot } from './reconcile-snapshot'

export function subscribeWorkspace(
  bridge: Pick<DesktopBridge, 'subscribe' | 'bootstrap'>,
  updateSnapshot: (snapshot: WorkspaceSnapshot) => void,
  report: (error: string) => void,
): () => void {
  let received = false
  const unsubscribe = bridge.subscribe((next) => {
    received = true
    updateSnapshot(next)
  })
  void bridge
    .bootstrap()
    .then((next) => {
      if (!received) updateSnapshot(next)
    })
    .catch((failure: unknown) => report(errorMessage(failure)))
  return unsubscribe
}

export function useWorkspaceSession(
  initialError: string | null,
  initialSnapshot?: WorkspaceSnapshot,
) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(initialSnapshot ?? null)
  const snapshotRef = useRef<WorkspaceSnapshot | null>(initialSnapshot ?? null)
  const [error, setError] = useState<string | null>(initialError)
  const [connecting, setConnecting] = useState(false)
  const [connectionFailure, setConnectionFailure] = useState<string | null>(null)

  const updateSnapshot = useCallback((next: WorkspaceSnapshot): void => {
    const reconciled = reconcileSnapshot(snapshotRef.current, next)
    snapshotRef.current = reconciled
    setSnapshot(reconciled)
  }, [])
  const report = useCallback((message: string): void => {
    console.error(message)
    setError(message)
  }, [])
  const operate = useCallback(
    async (operation: () => Promise<unknown>): Promise<boolean> => {
      setError(null)
      try {
        await operation()
        return true
      } catch (failure) {
        report(errorMessage(failure))
        return false
      }
    },
    [report],
  )
  const command = useCallback(
    (value: WorkspaceCommand): Promise<boolean> =>
      operate(async () => updateSnapshot(await window.cohort.command(value))),
    [operate, updateSnapshot],
  )
  const connect = async (): Promise<void> => {
    if (connecting) return
    setConnecting(true)
    setConnectionFailure(null)
    setError(null)
    try {
      updateSnapshot(await window.cohort.connect())
    } catch (failure) {
      const message = errorMessage(failure)
      console.error(message)
      setConnectionFailure(message)
    } finally {
      setConnecting(false)
    }
  }

  useEffect(() => {
    return subscribeWorkspace(window.cohort, updateSnapshot, report)
  }, [updateSnapshot, report])

  useEffect(() => {
    const refresh = (): void => {
      const projectId = snapshotRef.current?.activeProjectId
      if (projectId) void command({ type: COMMAND.refresh, projectId })
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [command])

  useEffect(() => {
    if (snapshot?.connection.status === CONNECTION_STATUS.ready) setConnectionFailure(null)
  }, [snapshot?.connection.status])

  const connectionError = connectionFailure ?? snapshot?.connection.error
  const connectionPending =
    connecting ||
    (snapshot?.connection.status === CONNECTION_STATUS.connecting && !connectionFailure)

  return {
    snapshot,
    snapshotRef,
    error,
    setError,
    connecting,
    connectionError,
    connectionPending,
    updateSnapshot,
    report,
    operate,
    command,
    connect,
  }
}
