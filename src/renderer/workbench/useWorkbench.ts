import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Project } from '../../shared/contracts/project'
import { errorMessage } from '../../shared/contracts/errors'
import { projectDirectory } from '../../shared/project-workspace'
import {
  WORKBENCH_LIMITS,
  addWorkbenchTab,
  emptyWorkbenchView,
  removeWorkbenchTab,
  sameWorkbenchScope,
  workbenchTabLabel,
  type WorkbenchContext,
  type WorkbenchPreferences,
  type WorkbenchFilesTab,
  type WorkbenchGitTab,
  type WorkbenchTool,
  type WorkbenchView,
} from '../../shared/workbench'
import { terminalRunning, type TerminalInfo } from '../../shared/terminal'
import {
  saveWorkbenchPreferences,
  updateWorkbenchDirectory,
  workbenchDimensions,
} from './preferences'
import { fileAncestors } from './file-tree'
import { useElementWidth } from './useElementWidth'
import { isPersonal } from '../../shared/personal'
import type { ImageSelection } from '../conversation/ConversationImage'

interface Options {
  project: Project | undefined
  discussionId?: string
  initial: WorkbenchPreferences
  report(message: string): void
}

export interface TerminalCloseRequest {
  terminal: TerminalInfo
  intent: 'close' | 'restart'
}

export function useWorkbench({ project, discussionId, initial, report }: Options) {
  const id = useId()
  const [workspaceRef, available] = useElementWidth()
  const [preferences, setPreferences] = useState(initial)
  const preferencesRef = useRef(preferences)
  const reportRef = useRef(report)
  reportRef.current = report
  const [resolved, setResolved] = useState<{
    key: string
    context: WorkbenchContext | null
    error: string | null
  }>({ key: '', context: null, error: null })
  const [retry, setRetry] = useState(0)
  const [sessions, setSessions] = useState<Record<string, TerminalInfo>>({})
  const sessionsRef = useRef(sessions)
  const retired = useRef(new Set<string>())
  const [terminalErrors, setTerminalErrors] = useState<
    Record<string, { sourceId: string; message: string }>
  >({})
  const [autoStart, setAutoStart] = useState<ReadonlySet<string>>(new Set())
  const [closeRequest, setCloseRequest] = useState<TerminalCloseRequest | null>(null)
  const [closeBusy, setCloseBusy] = useState(false)
  const [closeError, setCloseError] = useState<string | null>(null)
  const preparing = useRef(new Map<string, Promise<TerminalInfo>>())
  const [intent, setIntent] = useState<{
    key: string
    id: string
    tool: WorkbenchTool
    path?: string
  } | null>(null)
  const sourceKey = project
    ? `${project.id}\0${project.workspace?.id ?? project.id}\0${projectDirectory(project)}`
    : ''
  const sourceId = project?.workspace?.id ?? project?.id
  const imageScope = useMemo(
    () => (discussionId && sourceKey && sourceId ? { discussionId, sourceId } : null),
    [discussionId, sourceKey, sourceId],
  )
  const [selectedImage, setSelectedImage] = useState<{
    scope: NonNullable<typeof imageScope>
    id: string
    image: ImageSelection
  } | null>(null)
  const imagePreview = selectedImage?.scope === imageScope ? selectedImage : null
  const imageRequest = useRef<string | null>(null)
  const imageScopeRef = useRef(imageScope)
  imageScopeRef.current = imageScope
  const conversationImages = useMemo(
    () =>
      imageScope && {
        scope: imageScope,
        open(image: ImageSelection) {
          const id = crypto.randomUUID()
          imageRequest.current = id
          const show = () => {
            if (imageRequest.current === id && imageScopeRef.current === imageScope)
              setSelectedImage({ scope: imageScope, id, image })
          }
          if (image.reference.kind === 'https') show()
          else
            void image.request.then(
              (preview) => {
                if (preview) show()
              },
              () => {
                // The conversation tile displays the failure without replacing the current pane.
              },
            )
        },
      },
    [imageScope],
  )
  useEffect(() => {
    setSelectedImage((previous) => (previous?.scope === imageScope ? previous : null))
  }, [imageScope])
  const context = resolved.key === sourceKey ? resolved.context : null
  const displayContext =
    context ??
    (project &&
    resolved.context?.scope.projectId === project.id &&
    resolved.context.directory === projectDirectory(project)
      ? resolved.context
      : null)
  const directoryKey = displayContext?.scope.directoryKey ?? null
  const directoryKeyRef = useRef(directoryKey)
  directoryKeyRef.current = directoryKey
  const emptyView = useMemo(emptyWorkbenchView, [])
  const view = directoryKey ? (preferences.directories[directoryKey] ?? emptyView) : emptyView
  const dimensions = workbenchDimensions(available, view.width)

  useEffect(() => {
    let current = true
    if (!project) {
      setResolved({ key: sourceKey, context: null, error: null })
      return
    }
    void window.cohort.workbenchContext(project.id).then(
      (next) => {
        if (current) setResolved({ key: sourceKey, context: next, error: null })
      },
      (error: unknown) => {
        if (current) {
          const message = `Workspace tools could not open: ${errorMessage(error)}`
          setResolved({ key: sourceKey, context: null, error: message })
          reportRef.current(message)
        }
      },
    )
    return () => {
      current = false
    }
  }, [sourceKey, retry])

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        saveWorkbenchPreferences(preferences)
      } catch (error) {
        reportRef.current(`Workbench preferences could not be saved: ${errorMessage(error)}`)
      }
    }, 120)
    return () => clearTimeout(timer)
  }, [preferences])

  useEffect(() => {
    const save = (): void => {
      try {
        saveWorkbenchPreferences(preferencesRef.current)
      } catch (error) {
        reportRef.current(`Workbench preferences could not be saved: ${errorMessage(error)}`)
      }
    }
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  }, [])

  const changeDirectory = useCallback(
    (key: string, update: (previous: WorkbenchView) => WorkbenchView): void => {
      const previous = preferencesRef.current
      const view = update(previous.directories[key] ?? emptyWorkbenchView())
      const next = updateWorkbenchDirectory(
        previous,
        key,
        view,
        Object.values(sessionsRef.current)
          .filter(terminalRunning)
          .map((terminal) => terminal.context.scope.directoryKey),
      )
      preferencesRef.current = next
      setPreferences(next)
    },
    [],
  )
  const change = useCallback(
    (update: (previous: WorkbenchView) => WorkbenchView): void => {
      const key = directoryKeyRef.current
      if (key) changeDirectory(key, update)
    },
    [changeDirectory],
  )

  const rememberSession = useCallback((terminal: TerminalInfo): void => {
    if (retired.current.has(terminal.id)) return
    const next = { ...sessionsRef.current, [terminal.id]: terminal }
    sessionsRef.current = next
    setSessions(next)
  }, [])

  const forgetSession = useCallback((id: string): void => {
    retired.current.add(id)
    if (retired.current.size > 128) retired.current.delete(retired.current.values().next().value!)
    const next = { ...sessionsRef.current }
    delete next[id]
    sessionsRef.current = next
    setSessions(next)
    setAutoStart((previous) =>
      previous.has(id) ? new Set([...previous].filter((value) => value !== id)) : previous,
    )
  }, [])

  useEffect(
    () =>
      window.cohort.terminal.subscribe((event) => {
        if (event.type !== 'state' || retired.current.has(event.terminal.id)) return
        const terminal = event.terminal
        const key = terminal.context.scope.directoryKey
        const tabs = preferencesRef.current.directories[key]?.tabs
        const tab = tabs?.find((item) => item.id === terminal.tabId && item.kind === 'terminal')
        if (!tab || !tabs) return
        const label = workbenchTabLabel(tab, tabs)
        if (terminal.status === 'exited') {
          forgetSession(terminal.id)
          changeDirectory(key, (previous) => removeWorkbenchTab(previous, terminal.tabId))
          setCloseRequest((previous) => (previous?.terminal.id === terminal.id ? null : previous))
          if (terminal.message) reportRef.current(`${label} closed: ${terminal.message}`)
          else if (terminal.exitCode)
            reportRef.current(`${label} exited with code ${terminal.exitCode}.`)
        } else {
          rememberSession(terminal)
        }
      }),
    [changeDirectory, forgetSession, rememberSession],
  )

  const prepare = useCallback(
    (target: WorkbenchContext, tabId: string, start: boolean): Promise<TerminalInfo> => {
      const key = `${target.scope.projectId}:${target.scope.directoryKey}:${target.scope.sourceId}:${tabId}`
      let request = preparing.current.get(key)
      if (!request) {
        setTerminalErrors((previous) => {
          if (!previous[tabId]) return previous
          const next = { ...previous }
          delete next[tabId]
          return next
        })
        request = window.cohort.terminal
          .prepare(target.scope, tabId)
          .then(async (terminal) => {
            const tab = preferencesRef.current.directories[target.scope.directoryKey]?.tabs.find(
              (item) => item.id === tabId && item.kind === 'terminal',
            )
            if (!tab || retired.current.has(terminal.id)) {
              await window.cohort.terminal.close(terminal.id)
              forgetSession(terminal.id)
              return terminal
            }
            const latest = sessionsRef.current[terminal.id]
            if (!latest) rememberSession(terminal)
            return latest ?? terminal
          })
          .catch((error: unknown) => {
            setTerminalErrors((previous) => ({
              ...previous,
              [tabId]: { sourceId: target.scope.sourceId, message: errorMessage(error) },
            }))
            throw error
          })
          .finally(() => {
            preparing.current.delete(key)
          })
        preparing.current.set(key, request)
      }
      return request.then((terminal) => {
        if (start && terminal.status === 'prepared' && !retired.current.has(terminal.id))
          setAutoStart((previous) => new Set([...previous, terminal.id]))
        return terminal
      })
    },
    [rememberSession, forgetSession],
  )

  useEffect(() => {
    if (!context) return
    for (const tab of view.tabs) {
      if (tab.kind !== 'terminal') continue
      const existing = Object.values(sessionsRef.current).find(
        (terminal) =>
          terminal.tabId === tab.id &&
          terminal.context.scope.directoryKey === context.scope.directoryKey,
      )
      if (
        (!existing ||
          (existing.status === 'prepared' &&
            !sameWorkbenchScope(existing.context.scope, context.scope))) &&
        terminalErrors[tab.id]?.sourceId !== context.scope.sourceId
      )
        void prepare(context, tab.id, false).catch((error: unknown) =>
          reportRef.current(`Terminal could not be prepared: ${errorMessage(error)}`),
        )
    }
  }, [
    context?.scope.projectId,
    context?.scope.directoryKey,
    context?.scope.sourceId,
    view.tabs,
    sessions,
    terminalErrors,
    prepare,
  ])

  useEffect(() => {
    if (!intent) return
    if (intent.key !== sourceKey) {
      setIntent(null)
      return
    }
    if (!context) return
    try {
      const previous =
        preferencesRef.current.directories[context.scope.directoryKey] ?? emptyWorkbenchView()
      const next = addWorkbenchTab(previous, intent.tool, intent.id)
      const tabId = next.active
      const path = intent.path
      if (path)
        next.tabs = next.tabs.map((tab) =>
          tab.id === tabId && tab.kind === 'files'
            ? {
                ...tab,
                path,
                scroll: 0,
                folders: [...new Set([...tab.folders, ...fileAncestors(path)])].slice(
                  -WORKBENCH_LIMITS.savedFolders,
                ),
              }
            : tab,
        )
      changeDirectory(context.scope.directoryKey, () => next)
      if (intent.tool === 'terminal')
        void prepare(context, tabId, true).catch((error: unknown) =>
          reportRef.current(`Terminal could not open: ${errorMessage(error)}`),
        )
      requestAnimationFrame(() => document.getElementById(`${id}-tab-${tabId}`)?.focus())
    } catch (error) {
      reportRef.current(`Workspace tool could not open: ${errorMessage(error)}`)
    } finally {
      setIntent(null)
    }
  }, [intent, sourceKey, context, changeDirectory, prepare, id])

  const open = (tool: WorkbenchTool, path?: string): void => {
    if (isPersonal(project) && tool !== 'terminal') {
      reportRef.current('Open a folder or worktree to use Files and Git Diffs.')
      return
    }
    imageRequest.current = null
    setSelectedImage(null)
    if (project)
      setIntent({ key: sourceKey, id: crypto.randomUUID(), tool, ...(path ? { path } : {}) })
  }

  const closeTerminal = async (
    terminal: TerminalInfo,
    action: 'close' | 'restart',
  ): Promise<void> => {
    const restartProjectId =
      context?.scope.directoryKey === terminal.context.scope.directoryKey
        ? context.scope.projectId
        : terminal.context.scope.projectId
    const target =
      action === 'restart' ? await window.cohort.workbenchContext(restartProjectId) : null
    if (target && target.scope.directoryKey !== terminal.context.scope.directoryKey)
      throw new Error('The selected workspace changed. Open Terminal in the new workspace.')
    await window.cohort.terminal.close(terminal.id)
    forgetSession(terminal.id)
    if (target) {
      await prepare(target, terminal.tabId, true)
    } else {
      changeDirectory(terminal.context.scope.directoryKey, (previous) =>
        removeWorkbenchTab(previous, terminal.tabId),
      )
    }
  }

  const requestTerminalClose = (terminal: TerminalInfo, action: 'close' | 'restart'): void => {
    if (terminalRunning(terminal)) {
      setCloseError(null)
      setCloseRequest({ terminal, intent: action })
    } else {
      void closeTerminal(terminal, action).catch((error: unknown) =>
        reportRef.current(`Terminal ${action} failed: ${errorMessage(error)}`),
      )
    }
  }

  const closeTab = (tabId: string): void => {
    const tab = view.tabs.find((item) => item.id === tabId)
    if (tab?.kind === 'terminal' && context) {
      const terminal = Object.values(sessionsRef.current).find(
        (item) =>
          item.tabId === tabId && item.context.scope.directoryKey === context.scope.directoryKey,
      )
      if (terminal) {
        requestTerminalClose(terminal, 'close')
        return
      }
    }
    change((previous) => removeWorkbenchTab(previous, tabId))
  }

  return {
    id,
    personal: isPersonal(project),
    workspaceRef,
    context,
    displayContext,
    directoryKey,
    pendingOpen: intent?.key === sourceKey,
    contextError: resolved.key === sourceKey ? resolved.error : null,
    retryContext: () => setRetry((previous) => previous + 1),
    view,
    imagePreview,
    conversationImages,
    dimensions,
    sessions: Object.values(sessions),
    terminalErrors,
    retryTerminal: (tabId: string) => {
      if (context)
        void prepare(context, tabId, false).catch((error: unknown) =>
          reportRef.current(`Terminal could not be prepared: ${errorMessage(error)}`),
        )
    },
    autoStart,
    open,
    revealFiles: (path?: string) => open('files', path),
    revealGitDiffs: () => open('git-diffs'),
    hide: () => {
      imageRequest.current = null
      if (imagePreview) {
        setSelectedImage(null)
        if (!dimensions.compact) return
      }
      setIntent(null)
      change((previous) => ({ ...previous, open: false }))
    },
    change,
    changeFiles: (
      key: string,
      tabId: string,
      update: (previous: WorkbenchFilesTab) => WorkbenchFilesTab,
    ) =>
      changeDirectory(key, (previous) => ({
        ...previous,
        tabs: previous.tabs.map((tab) =>
          tab.id === tabId && tab.kind === 'files' ? update(tab) : tab,
        ),
      })),
    changeGit: (
      key: string,
      tabId: string,
      update: (previous: WorkbenchGitTab) => WorkbenchGitTab,
    ) =>
      changeDirectory(key, (previous) => ({
        ...previous,
        tabs: previous.tabs.map((tab) =>
          tab.id === tabId && tab.kind === 'git-diffs' ? update(tab) : tab,
        ),
      })),
    closeTab,
    closeRequest,
    closeBusy,
    closeError,
    cancelClose: () => {
      if (!closeBusy) setCloseRequest(null)
    },
    confirmClose: async () => {
      if (!closeRequest || closeBusy) return
      setCloseBusy(true)
      setCloseError(null)
      try {
        await closeTerminal(closeRequest.terminal, closeRequest.intent)
        setCloseRequest(null)
      } catch (error) {
        setCloseError(errorMessage(error))
      } finally {
        setCloseBusy(false)
      }
    },
    restart: (terminal: TerminalInfo) => requestTerminalClose(terminal, 'restart'),
  }
}

export type Workbench = ReturnType<typeof useWorkbench>
