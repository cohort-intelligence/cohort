import { lazy, Suspense, type ReactNode } from 'react'
import type { Project } from '../../shared/contracts/project'
import { WORKBENCH_LIMITS } from '../../shared/workbench'
import { PaneResizeHandle } from '../workspace/PaneResizeHandle'
import { FilesPane } from './FilesPane'
import { GitDiffsPane } from './GitDiffsPane'
import { ImagePreviewPane } from './ImagePreviewPane'
import type { Workbench } from './useWorkbench'

const TerminalHost = lazy(() =>
  import('./TerminalHost').then((module) => ({ default: module.TerminalHost })),
)

export function WorkbenchPanel({
  project,
  workbench,
  terminalFontFamily,
  visible,
  fullscreen,
  workspacePicker,
  refresh,
  refreshGit,
  report,
}: {
  project: Project | undefined
  workbench: Workbench
  terminalFontFamily: string | null
  visible: boolean
  fullscreen: boolean
  workspacePicker?(branch: string | null | undefined): ReactNode
  refresh(): Promise<boolean>
  refreshGit(): Promise<void>
  report(message: string): void
}) {
  const { id, context, view, imagePreview } = workbench
  const toolsVisible = visible && !imagePreview
  const gitContext = context ?? workbench.displayContext
  const terminalVisible = (tabId: string, directoryKey: string): boolean =>
    toolsVisible &&
    directoryKey === workbench.directoryKey &&
    view.active === tabId &&
    view.tabs.some((tab) => tab.id === tabId && tab.kind === 'terminal')
  return (
    <aside className="workbench-pane" aria-label="Workspace tools" hidden={!visible}>
      {!fullscreen && (
        <PaneResizeHandle
          label="Resize workspace tools"
          side="left"
          width={workbench.dimensions.width}
          minimum={WORKBENCH_LIMITS.minimum}
          maximum={workbench.dimensions.maximum}
          resize={(width) => workbench.change((previous) => ({ ...previous, width }))}
        />
      )}
      {visible && imagePreview && (
        <ImagePreviewPane key={imagePreview.id} image={imagePreview.image} />
      )}
      {!context && !imagePreview && (
        <div className="workbench-empty-note" role={workbench.contextError ? 'alert' : 'status'}>
          {workbench.contextError ?? 'Resolving the selected workspace...'}
          {workbench.contextError && (
            <button onClick={workbench.retryContext}>Retry workspace tools</button>
          )}
        </div>
      )}
      {view.tabs
        .filter((tab) => tab.kind === 'files')
        .map((tab) => (
          <section
            key={tab.id}
            id={`${id}-panel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab.id}`}
            className="workbench-tool-panel"
            hidden={!toolsVisible || view.active !== tab.id}
          >
            {project && context && (
              <FilesPane
                project={project}
                context={context}
                view={tab}
                visible={toolsVisible && view.active === tab.id}
                change={(update) =>
                  workbench.changeFiles(context.scope.directoryKey, tab.id, update)
                }
                refresh={refresh}
                report={report}
              />
            )}
          </section>
        ))}
      {view.tabs
        .filter((tab) => tab.kind === 'git-diffs')
        .map((tab) => (
          <section
            key={tab.id}
            id={`${id}-panel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab.id}`}
            className="workbench-tool-panel"
            hidden={!toolsVisible || view.active !== tab.id}
          >
            {gitContext && (
              <GitDiffsPane
                project={project}
                context={gitContext}
                view={tab}
                visible={toolsVisible && view.active === tab.id}
                workspacePicker={workspacePicker}
                change={(update) =>
                  workbench.changeGit(gitContext.scope.directoryKey, tab.id, update)
                }
                refresh={refreshGit}
                retryContext={workbench.retryContext}
                report={report}
                terminal={() => workbench.open('terminal')}
              />
            )}
          </section>
        ))}
      {view.tabs
        .filter(
          (tab) =>
            tab.kind === 'terminal' &&
            !workbench.sessions.some(
              (session) =>
                session.tabId === tab.id &&
                session.context.scope.directoryKey === workbench.directoryKey,
            ),
        )
        .map((tab) => (
          <section
            key={tab.id}
            id={`${id}-panel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab.id}`}
            className="workbench-tool-panel"
            hidden={!toolsVisible || view.active !== tab.id}
          >
            <div
              className="workbench-empty-note"
              role={workbench.terminalErrors[tab.id] ? 'alert' : 'status'}
            >
              {workbench.terminalErrors[tab.id]?.message ?? 'Preparing terminal...'}
              {workbench.terminalErrors[tab.id] && (
                <button onClick={() => workbench.retryTerminal(tab.id)}>Retry terminal</button>
              )}
            </div>
          </section>
        ))}
      {workbench.sessions.map((session) => (
        <section
          key={session.id}
          id={`${id}-panel-${session.tabId}`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${session.tabId}`}
          className="workbench-tool-panel"
          hidden={!terminalVisible(session.tabId, session.context.scope.directoryKey)}
        >
          <Suspense
            fallback={
              <div className="workbench-empty-note" role="status">
                Loading terminal...
              </div>
            }
          >
            <TerminalHost
              info={session}
              fontFamily={terminalFontFamily}
              visible={terminalVisible(session.tabId, session.context.scope.directoryKey)}
              autoStart={workbench.autoStart.has(session.id)}
              restart={() => workbench.restart(session)}
              focusTab={() => document.getElementById(`${id}-tab-${session.tabId}`)?.focus()}
            />
          </Suspense>
        </section>
      ))}
    </aside>
  )
}
