import { ArrowLeft, Copy, FolderTree, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Project, FileView } from '../../shared/contracts/project'
import { errorMessage } from '../../shared/contracts/errors'
import {
  sameWorkbenchScope,
  WORKBENCH_LIMITS,
  type WorkbenchContext,
  type WorkbenchFilesTab,
} from '../../shared/workbench'
import { buildFileTree } from './file-tree'
import { FileTree } from './FileTree'
import { SyntaxPreview } from './SyntaxPreview'
import { fileSyntax } from './highlight'
import { useElementWidth } from './useElementWidth'

export function FilesPane({
  project,
  context,
  view,
  visible,
  change,
  refresh,
  report,
}: {
  project: Project
  context: WorkbenchContext
  view: WorkbenchFilesTab
  visible: boolean
  change(update: (previous: WorkbenchFilesTab) => WorkbenchFilesTab): void
  refresh(): Promise<boolean>
  report(message: string): void
}) {
  const [ref, width] = useElementWidth()
  const compact = width < WORKBENCH_LIMITS.filesSplit
  const [refreshing, setRefreshing] = useState(false)
  const [revision, setRevision] = useState(0)
  const generation = useRef(0)
  const [result, setResult] = useState<{
    key: string
    file: FileView | null
    error: string | null
  } | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  const treePane = useRef<HTMLDivElement>(null)
  const filterInput = useRef<HTMLInputElement>(null)
  const backToFiles = useRef<HTMLButtonElement>(null)
  const focusedControl = useRef<'tree' | 'back' | null>(null)
  const restoring = useRef(false)
  const previewScroll = useRef(view.scroll)
  previewScroll.current = view.scroll
  const key = `${context.scope.directoryKey}\0${context.scope.sourceId}\0${project.codeState?.id ?? ''}\0${view.path ?? ''}\0${revision}`
  const current = result?.key === key ? result : null
  // IPC snapshots clone the index; its Code State changes when indexed paths/content change.
  const nodes = useMemo(
    () => buildFileTree(project.files, view.query),
    [context.scope.sourceId, project.codeState?.id, view.query],
  )

  useEffect(() => {
    const selection = ++generation.current
    if (!visible || !view.path || current) return
    void window.cohort.readWorkbenchFile(context.scope, view.path).then(
      (response) => {
        if (selection === generation.current && sameWorkbenchScope(response.scope, context.scope))
          setResult({ key, file: response.file, error: null })
      },
      (error: unknown) => {
        if (selection === generation.current)
          setResult({ key, file: null, error: errorMessage(error) })
      },
    )
    return () => {
      generation.current++
    }
  }, [key, visible])

  useLayoutEffect(() => {
    const element = preview.current
    if (visible && element && current?.file) {
      restoring.current = true
      element.scrollTop = previewScroll.current
      requestAnimationFrame(() => {
        restoring.current = false
      })
    }
  }, [key, Boolean(current?.file), visible, compact])

  const select = (path: string): void => {
    change((previous) => ({ ...previous, path, scroll: 0 }))
  }
  const refreshFiles = async (): Promise<void> => {
    setRefreshing(true)
    try {
      if (await refresh()) {
        setRevision((value) => value + 1)
        setResult(null)
      }
    } finally {
      setRefreshing(false)
    }
  }
  const showTree = !compact || !view.path
  useEffect(() => {
    const remember = (event: FocusEvent): void => {
      if (!(event.target instanceof HTMLElement) || event.target === document.body) return
      focusedControl.current = treePane.current?.contains(event.target)
        ? 'tree'
        : event.target === backToFiles.current
          ? 'back'
          : null
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])
  useLayoutEffect(() => {
    if (!visible) return
    if (!showTree && focusedControl.current === 'tree')
      backToFiles.current?.focus({ preventScroll: true })
    else if (!compact && focusedControl.current === 'back')
      filterInput.current?.focus({ preventScroll: true })
  }, [visible, showTree, compact])
  return (
    <div className="workbench-files" data-compact={compact} ref={ref} hidden={!visible}>
      <div className="workbench-files-toolbar">
        <span className="workbench-directory" title={context.directory}>
          {context.directory}
        </span>
        <button
          className="icon-button"
          aria-label="Refresh files"
          title="Refresh files (no automatic file watcher)"
          disabled={refreshing}
          onClick={() => void refreshFiles()}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {project.scanError && (
        <p className="workbench-local-error" role="alert">
          {project.scanError}
        </p>
      )}
      <div className="workbench-file-columns">
        <div className="workbench-tree-pane" ref={treePane} hidden={!showTree}>
          <label className="workbench-file-filter">
            <Search size={14} />
            <input
              ref={filterInput}
              id={`${view.id}-file-filter`}
              aria-label="Filter project files"
              placeholder="Find a file..."
              maxLength={200}
              value={view.query}
              onChange={(event) =>
                change((previous) => ({ ...previous, query: event.target.value }))
              }
            />
            {view.query && (
              <button
                className="icon-button"
                aria-label="Clear file filter"
                onClick={() => {
                  change((previous) => ({ ...previous, query: '' }))
                  filterInput.current?.focus({ preventScroll: true })
                }}
              >
                <X size={13} />
              </button>
            )}
          </label>
          <div className="workbench-tree-scroll">
            {nodes.length ? (
              <FileTree
                nodes={nodes}
                folders={view.folders}
                filtered={Boolean(view.query.trim())}
                selected={view.path}
                select={select}
                toggle={(path) => {
                  if (
                    !view.folders.includes(path) &&
                    view.folders.length >= WORKBENCH_LIMITS.savedFolders
                  ) {
                    report(
                      'At most 2,000 expanded folders can be remembered. Collapse a folder first.',
                    )
                    return
                  }
                  change((previous) => ({
                    ...previous,
                    folders: previous.folders.includes(path)
                      ? previous.folders.filter((folder) => folder !== path)
                      : [...previous.folders, path],
                  }))
                }}
              />
            ) : (
              <p className="workbench-empty-note">
                {view.query ? 'No matching files.' : 'No indexed files in this directory.'}
              </p>
            )}
          </div>
          <p className="workbench-index-note">
            {project.workspace?.repositoryPath
              ? 'Git-indexed and non-ignored files. Empty folders are not listed.'
              : 'Project file index. Generated folders and empty folders are not listed.'}
          </p>
        </div>
        <div className="workbench-file-preview" hidden={compact && showTree}>
          {view.path ? (
            <>
              <div className="workbench-preview-toolbar">
                {compact && (
                  <button
                    ref={backToFiles}
                    className="icon-button"
                    aria-label="Back to files"
                    onClick={() => {
                      setResult(null)
                      change((previous) => ({ ...previous, path: null, scroll: 0 }))
                      requestAnimationFrame(() =>
                        filterInput.current?.focus({ preventScroll: true }),
                      )
                    }}
                  >
                    <ArrowLeft size={14} />
                    <span>Files</span>
                  </button>
                )}
                <span className="workbench-preview-path" title={view.path}>
                  {view.path}
                </span>
                <span className="workbench-file-language">
                  {fileSyntax(view.path)?.label ?? 'Plain text'}
                </span>
                <span className="workbench-readonly">Read only</span>
                <button
                  className="icon-button"
                  aria-label="Copy file content"
                  title="Copy complete file content"
                  disabled={!current?.file}
                  onClick={() => {
                    if (current?.file)
                      void window.cohort
                        .copy(current.file.content)
                        .catch((error: unknown) =>
                          report(`File could not be copied: ${errorMessage(error)}`),
                        )
                  }}
                >
                  <Copy size={14} />
                </button>
              </div>
              {current?.error ? (
                <div className="workbench-file-error" role="alert">
                  <p>{current.error}</p>
                  <button
                    onClick={() => {
                      setResult(null)
                      setRevision((value) => value + 1)
                    }}
                  >
                    Retry preview
                  </button>
                </div>
              ) : !current?.file ? (
                <p className="workbench-empty-note" role="status">
                  Reading file...
                </p>
              ) : (
                <div
                  className="workbench-preview-scroll"
                  ref={preview}
                  tabIndex={0}
                  role="region"
                  aria-label={`Source preview: ${view.path}`}
                  onScroll={(event) => {
                    if (!restoring.current) {
                      const scroll = event.currentTarget.scrollTop
                      change((previous) => ({ ...previous, scroll }))
                    }
                  }}
                >
                  <SyntaxPreview path={view.path} content={current.file.content} />
                </div>
              )}
            </>
          ) : (
            <div className="workbench-file-welcome">
              <FolderTree size={26} />
              <strong>Explore your source</strong>
              <p>
                Select a file to preview it here.
                <br />
                Files are read-only; your conversation is preserved.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
