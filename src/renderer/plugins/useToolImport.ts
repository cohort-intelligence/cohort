import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { WorkspaceSnapshot } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import type {
  ToolImportCandidate,
  ToolImportCatalogue,
  ToolImportPreview,
} from '../../shared/tool-import'
import { useAsyncAction } from '../components/useAsyncAction'
import { pluginError } from './plugin-errors'
import {
  applyImportedPlugins,
  pluginTargetError,
  type PluginImportTarget,
} from './plugin-import-target'

type Operation = 'discover' | 'browse' | 'scan' | 'commit'
interface Props {
  projectId?: string
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  reportError(error: unknown): void
  target?: PluginImportTarget
  direct: boolean
  kind?: ToolImportCandidate['kind']
  completed(): void
}
function defaultCandidate(candidate: ToolImportCandidate): boolean {
  return (
    candidate.enabled && candidate.duplicate === 'new' && candidate.availability === 'importable'
  )
}
function identity(candidate: ToolImportCandidate): string {
  return candidate.identity ?? JSON.stringify([candidate.kind, candidate.name, candidate.origins])
}
function toggle(current: string[], id: string, checked: boolean): string[] {
  return checked ? [...new Set([...current, id])] : current.filter((value) => value !== id)
}

export function useToolImport({
  projectId,
  snapshot,
  updateSnapshot,
  reportError,
  target,
  direct,
  kind,
  completed,
}: Props) {
  const [step, setStep] = useState<'sources' | 'review' | 'done'>('sources')
  const [catalogue, setCatalogue] = useState<ToolImportCatalogue | null>(null)
  const [sourceIds, setSourceIds] = useState<string[]>([])
  const [preview, setPreview] = useState<ToolImportPreview | null>(null)
  const [previewSources, setPreviewSources] = useState<string[]>()
  const [selected, setSelected] = useState<string[]>([])
  const choices = useRef(new Map<string, boolean>())
  const [copyConfiguredValues, setCopyConfiguredValues] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [selectionPending, setSelectionPending] = useState(false)
  const savedIds = useRef<string[] | null>(null)
  const disposed = useRef(false)
  const previewRef = useRef<string | null>(null)
  const attemptedSources = useRef<string[] | null>(null)
  const scanRef = useRef<string | null>(null)
  const operationRef = useRef<Operation | null>(null)
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(null),
    onError: (failure) => {
      if (disposed.current) {
        reportError(failure)
        return
      }
      const message = pluginError(failure, [])
      setError(
        savedIds.current
          ? `Capabilities are saved in the library, but were not selected for the Agent. Retry selection without importing again. ${message}`
          : message,
      )
      if (
        operationRef.current === 'commit' &&
        snapshotRef.current.toolImportProgress?.previewId === previewRef.current &&
        snapshotRef.current.toolImportProgress.status === 'complete' &&
        !target
      )
        setStep('done')
    },
    busyChanged: (value) => {
      if (!value) {
        operationRef.current = null
        setOperation(null)
      }
    },
  })
  const perform = (kind: Operation, action: () => Promise<void>): void => {
    void execute(async () => {
      operationRef.current = kind
      setOperation(kind)
      await action()
    })
  }
  useEffect(() => {
    disposed.current = false
    perform('discover', async () => {
      const result = await window.cohort.discoverToolImportSources(projectId)
      if (disposed.current) return
      const sources = result.sources.filter(
        (source) =>
          !kind ||
          source.kinds.includes(kind) ||
          (source.status === 'error' && !source.kinds.length),
      )
      setCatalogue({ ...result, sources })
      if (!direct)
        setSourceIds(
          sources
            .filter(
              (source) =>
                source.status === 'detected' &&
                source.scope === 'user' &&
                source.defaultSelected !== false,
            )
            .map((source) => source.id),
        )
    })
    return () => {
      disposed.current = true
      if (scanRef.current) void window.cohort.cancelToolImport(scanRef.current).catch(reportError)
      if (previewRef.current)
        void window.cohort.discardToolImportPreview(previewRef.current).catch(reportError)
    }
  }, [])

  const browse = (kind: 'skill' | 'mcp'): void => {
    perform('browse', async () => {
      const source = await window.cohort.chooseToolImportSource({
        kind,
        ...(projectId ? { projectId } : {}),
      })
      if (!source || disposed.current) return
      setCatalogue((current) =>
        current ? { ...current, sources: [...current.sources, source] } : current,
      )
      if (source.status === 'detected') setSourceIds((current) => toggle(current, source.id, true))
    })
  }
  const scan = (): void => {
    perform('scan', async () => {
      attemptedSources.current = sourceIds
      const requestId = crypto.randomUUID()
      scanRef.current = requestId
      const priorCopies = new Set(
        preview?.candidates
          .filter((candidate) => copyConfiguredValues.includes(candidate.id))
          .map(identity),
      )
      let result: ToolImportPreview
      try {
        result = await window.cohort.previewToolImport({ requestId, sourceIds })
      } catch (failure) {
        if (disposed.current && /AbortError|aborted/i.test(pluginError(failure, []))) return
        throw failure
      } finally {
        if (scanRef.current === requestId) scanRef.current = null
      }
      if (disposed.current) {
        await window.cohort.discardToolImportPreview(result.id)
        return
      }
      const previous = previewRef.current
      previewRef.current = result.id
      const candidates = result.candidates.filter((candidate) => !kind || candidate.kind === kind)
      setPreview({ ...result, candidates })
      setPreviewSources(sourceIds)
      const nextSelected = candidates
        .filter(
          (candidate) =>
            candidate.availability !== 'unsupported' &&
            (candidate.duplicate !== 'existing' || Boolean(target)) &&
            (choices.current.get(identity(candidate)) ?? (!target && defaultCandidate(candidate))),
        )
        .map((candidate) => candidate.id)
      setSelected(nextSelected)
      setCopyConfiguredValues(
        candidates
          .filter(
            (candidate) =>
              nextSelected.includes(candidate.id) &&
              candidate.duplicate !== 'existing' &&
              candidate.availableCredentialNames.length > 0 &&
              priorCopies.has(identity(candidate)),
          )
          .map((candidate) => candidate.id),
      )
      if (!direct) setStep('review')
      if (previous) await window.cohort.discardToolImportPreview(previous)
    })
  }
  const readSelectedSources = useEffectEvent(scan)
  useEffect(() => {
    if (!direct || busy || selectionPending) return
    if (!sourceIds.length) attemptedSources.current = null
    else if (attemptedSources.current !== sourceIds) readSelectedSources()
  }, [direct, busy, selectionPending, sourceIds])

  const importReady = Boolean(preview && (!direct || previewSources === sourceIds))
  const selectionError = pluginTargetError(snapshot, target)
  const commit = (enable = false): void => {
    perform('commit', async () => {
      if (enable && selectionError) throw new Error(selectionError)
      if (!preview || !importReady) throw new Error('Read the selected sources before importing.')
      if (savedIds.current) {
        const next = await window.cohort.bootstrap()
        updateSnapshot(next)
        if (enable && target)
          await applyImportedPlugins(next, savedIds.current, target, updateSnapshot)
        completed()
        return
      }
      if (selected.some((id) => !preview.candidates.some((candidate) => candidate.id === id)))
        throw new Error('Review the selected items before importing.')
      let next: WorkspaceSnapshot
      try {
        next = await window.cohort.command({
          type: COMMAND.importToolCapabilities,
          previewId: preview.id,
          selected,
          copyConfiguredValues: copyConfiguredValues.filter((id) => selected.includes(id)),
        })
      } catch (failure) {
        const current = await window.cohort.bootstrap()
        updateSnapshot(current)
        if (
          target &&
          current.toolImportProgress?.previewId === preview.id &&
          current.toolImportProgress.status === 'complete'
        ) {
          savedIds.current = current.toolImportProgress.resolved.map((entry) => entry.pluginId)
          setSelectionPending(true)
        }
        throw failure
      }
      updateSnapshot(next)
      if (
        next.toolImportProgress?.previewId !== preview.id ||
        next.toolImportProgress.status !== 'complete'
      )
        throw new Error(
          'The import did not return a completed result. Check the Plugin library before retrying.',
        )
      if (target) {
        savedIds.current = next.toolImportProgress.resolved.map((entry) => entry.pluginId)
        setSelectionPending(true)
        if (enable) await applyImportedPlugins(next, savedIds.current, target, updateSnapshot)
        completed()
      } else setStep('done')
    })
  }
  const selectCandidates = (ids: string[], checked: boolean) => {
    const targetIds = new Set(ids)
    for (const candidate of preview?.candidates ?? []) {
      if (targetIds.has(candidate.id)) choices.current.set(identity(candidate), checked)
    }
    setSelected((current) =>
      checked ? [...new Set([...current, ...ids])] : current.filter((id) => !targetIds.has(id)),
    )
    if (!checked) setCopyConfiguredValues((current) => current.filter((id) => !targetIds.has(id)))
  }
  const progress =
    snapshot.toolImportProgress?.previewId === preview?.id ? snapshot.toolImportProgress : null
  return {
    step,
    setStep,
    catalogue,
    kind,
    sourceIds,
    preview,
    selected,
    copyConfiguredValues,
    error,
    operation,
    busy,
    browse,
    scan,
    commit,
    importReady,
    progress,
    selectionPending,
    selectionError,
    reuseExisting: Boolean(target),
    blocked: Boolean(snapshot.settings?.globalError),
    toggleSource: (id: string, checked: boolean) =>
      setSourceIds((current) => toggle(current, id, checked)),
    toggleCandidate: (id: string, checked: boolean) => selectCandidates([id], checked),
    selectCandidates,
    toggleCredentials: (id: string, checked: boolean) =>
      setCopyConfiguredValues((current) => toggle(current, id, checked)),
  }
}
