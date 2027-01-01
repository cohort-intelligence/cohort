import { renderWorkspaceBody } from './workspace/WorkspaceBody'
import { WorkspaceDialogs } from './workspace/WorkspaceDialogs'
import { WorkspaceProviders } from './workspace/WorkspaceProviders'
import { useWorkspaceFocus } from './workspace/useWorkspaceFocus'
import { usePluginDialogs } from './plugins/usePluginDialogs'
import { useConversationPluginPanel } from './plugins/useConversationPluginPanel'
import { useWorkspaceView } from './workspace/useWorkspaceView'
import { useWorkspaceActions } from './workspace/useWorkspaceActions'
import { useAgentCreationFlow } from './workspace/useAgentCreationFlow'
import { renderWorkspaceSettings } from './settings/WorkspaceSettings'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { BrandMark } from './components/BrandMark'
import type { WorkspaceSnapshot, Message } from '../shared/contracts'
import { UPDATE_STATUS } from '../shared/app-updates'
import { COMMAND } from '../shared/command-types'

import { RecentWorkspaces } from './workspace/RecentWorkspaces'
import { isPersonal } from '../shared/personal'
import { projectDirectory } from '../shared/project-workspace'
import { isModelConnected } from '../shared/model-connections'

import type { WorkbenchTarget } from './workbench/navigation'
import { ErrorBanner } from './workspace/ErrorBanner'
import { WorkspaceHeader } from './workspace/WorkspaceHeader'
import { WorkspaceSidebar } from './workspace/WorkspaceSidebar'
import { ProjectTeam } from './workspace/ProjectTeam'
import { MemberSheet } from './team/MemberSheet'
import {
  deleteDiscussionModal,
  removeAgentModal,
  type WorkspaceModal as Modal,
} from './workspace/modal-commands'
import { loadWorkspaceUI } from './workspace/ui-storage'
import { useAgentDraftCache } from './conversation/useAgentDraftCache'
import { useTeamDraftCache } from './team/useTeamDraftCache'
import { useConversationLayout } from './conversation/useConversationLayout'
import { useWorkspaceNavigation } from './workspace/useWorkspaceNavigation'
import { useWorkspaceSession } from './workspace/useWorkspaceSession'
import { useWorkspaceShortcuts } from './workspace/useWorkspaceShortcuts'
import { workspaceError } from './workspace/workspace-errors'
import { PaneResizeHandle } from './workspace/PaneResizeHandle'
import { usePaneLayout } from './workspace/usePaneLayout'
import { PANE_LIMITS } from './workspace/pane-layout'
import type { InitialAppearance } from './workspace/appearance'
import { useAppearance } from './workspace/useAppearance'
import { loadReadReceipts } from './conversation/unread-updates'
import { useUnreadUpdates } from './conversation/useUnreadUpdates'
import { SourceWorkspaceDialog } from './workspace/SourceWorkspaceDialog'
import { SourceWorkspacePicker } from './workspace/SourceWorkspacePicker'
import type { ModelProvider } from '../shared/model-provider'

import { useSettingsNavigation } from './settings/useSettingsNavigation'

import { loadWorkbenchPreferences } from './workbench/preferences'
import { useWorkbench } from './workbench/useWorkbench'
import { ToolPicker, WorkbenchTools } from './workbench/WorkbenchTools'
import { ImagePreviewHeader } from './workbench/ImagePreviewPane'

export function App({
  initialAppearance,
  initialSnapshot,
}: {
  initialAppearance: InitialAppearance
  initialSnapshot?: WorkspaceSnapshot
}) {
  const [loadedUI] = useState(loadWorkspaceUI)
  const [loadedReceipts] = useState(loadReadReceipts)
  const [loadedWorkbench] = useState(loadWorkbenchPreferences)
  const {
    snapshot,
    snapshotRef,
    error,
    setError,
    connecting,
    connectionError,
    updateSnapshot,
    report,
    operate,
    command,
    connect,
  } = useWorkspaceSession(
    [loadedUI.error, loadedReceipts.error, loadedWorkbench.error].filter(Boolean).join('\n') ||
      null,
    initialSnapshot,
  )
  const openExternal = useCallback(
    (href: string): void => {
      void operate(() => window.cohort.openExternal(href))
    },
    [operate],
  )
  const refreshProviderModels = useCallback(
    async (provider: ModelProvider) => {
      updateSnapshot(await window.cohort.listProviderModels(provider))
    },
    [updateSnapshot],
  )
  const appearance = useAppearance(
    initialAppearance,
    snapshot?.settings?.global.appearance ?? initialAppearance.preference,
    snapshot?.settings?.global.reduceTransparency ?? initialAppearance.reduceTransparency,
    snapshot?.settings?.global.surfaceTransparency ?? initialAppearance.surfaceTransparency,
    {
      appearance: (value) => command({ type: COMMAND.saveAppearance, appearance: value }),
      reduceTransparency: (value) =>
        command({ type: COMMAND.saveTransparency, reduceTransparency: value }),
      surfaceTransparency: (value) =>
        command({ type: COMMAND.saveSurfaceTransparency, surfaceTransparency: value }),
    },
    report,
  )
  const project = snapshot?.activeProjectId
    ? snapshot.projects.find((item) => item.id === snapshot.activeProjectId)
    : snapshot?.personal
  const personal = isPersonal(project)
  const [projectHomeOpen, setProjectHomeOpen] = useState(false)
  const directory = project && !personal ? projectDirectory(project) : undefined
  useEffect(() => {
    if (directory) setProjectHomeOpen(false)
  }, [directory, project?.id, project?.lastOpenedAt])
  const navigation = useWorkspaceNavigation(loadedUI.state, snapshot, snapshotRef, project, report)
  const {
    ui,
    selectDiscussion,
    clearDiscussionSelection,
    clearDiscussionData,
    selectAgent,
    clearSentDraft,
    clearSentImages,
    clearSentLinks,
  } = navigation
  const bindAgentDraft = useAgentDraftCache(snapshot)
  const bindSheetDraft = useAgentDraftCache(snapshot)
  const [added, setAdded] = useState<string>()
  const addedMember = project?.team.members.find((m) => m.id === added)
  const bindTeamDraft = useTeamDraftCache(snapshot)
  const layout = usePaneLayout()
  const agentPanelId = useId()
  const [profile, setProfile] = useState<{ projectId: string; id: string }>()
  const inspected =
    project && project.id === profile?.projectId
      ? project.team.members.find((m) => m.id === profile.id)
      : undefined
  const inspectMember = (id: string) => {
    if (project && !personal) setProfile({ projectId: project.id, id })
  }
  const [detail, setDetail] = useState<{
    discussionId: string
    memberId: string
    callId?: string
  }>()
  const view = useWorkspaceView(snapshot, project, ui, detail)
  useEffect(() => {
    setDetail(undefined)
    setAdded(undefined)
  }, [project?.id, view.discussion?.id])
  const workbench = useWorkbench({
    project,
    discussionId: view.discussion?.id,
    initial: loadedWorkbench.state,
    report,
  })
  const workbenchVisible =
    Boolean(
      workbench.imagePreview ||
      (workbench.view.open && workbench.view.tabs.length) ||
      workbench.pendingOpen,
    ) && !projectHomeOpen
  const workbenchMode = !workbenchVisible
    ? undefined
    : workbench.dimensions.compact
      ? 'compact'
      : workbench.view.expanded && !workbench.imagePreview
        ? 'expanded'
        : 'split'
  const workbenchFullscreen = workbenchMode === 'compact' || workbenchMode === 'expanded'
  const [recentTarget, setRecentTarget] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!recentTarget) return
    if (recentTarget === directory && !projectHomeOpen && !workbench.contextError) {
      if (!workbench.context) return
      if (workbench.dimensions.compact && workbenchVisible) workbench.hide()
      else if (workbenchMode === 'expanded')
        workbench.change((previous) => ({ ...previous, expanded: false }))
    }
    setRecentTarget(null)
  }, [recentTarget, directory, projectHomeOpen, workbench, workbenchVisible, workbenchMode])
  const selectConversationAgent = (id: string, message?: Message): void => {
    if (workbenchFullscreen) workbench.hide()
    if (message || member?.id !== id) actions.changeQuote(message, id)
    pluginPanel.close()
    setDetail(undefined)
    selectAgent(id)
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }))
  }
  const [modal, setModal] = useState<Modal | null>(null)
  const pluginDialogs = usePluginDialogs(project && !personal ? project.id : undefined)
  const pluginRequest = pluginDialogs.request
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [reloadPending, setReloadPending] = useState(false)
  const settingsBlockedRef = useRef(false)
  const settings = useSettingsNavigation(settingsBlockedRef)
  const agentCreation = useAgentCreationFlow({
    project,
    personal,
    settings,
    snapshotRef,
    onAdded: setAdded,
  })
  const { agentCreationOpen, openAgentCreation, duplicateAgent, configureAgent } = agentCreation
  const settingsBlocked =
    Boolean(modal) ||
    agentCreationOpen ||
    Boolean(pluginRequest) ||
    Boolean(workbench.closeRequest) ||
    workspacePickerOpen ||
    settingsBusy ||
    reloadPending
  settingsBlockedRef.current = settingsBlocked
  const showModelConnections = useCallback(
    (source?: HTMLElement) => {
      settings.show('global', source)
      settings.changeCategory('providers')
    },
    [settings.show, settings.changeCategory],
  )
  const showTeam = useCallback(() => settings.show('repository'), [settings.show])
  const managePlugins = useCallback(
    (source?: HTMLElement, tab?: 'skill' | 'mcp') => {
      settings.show('global', source)
      if (tab) settings.setLibraryTab(tab)
      settings.changeCategory('plugins')
    },
    [settings.show, settings.changeCategory, settings.setLibraryTab],
  )
  const [pending, setPending] = useState(false)
  const {
    projectDiscussions,
    discussion,
    tabs,
    member,
    viewKey,
    activities,
    usesCustomProvider,
    modelConnection,
  } = view
  const personalConnected = modelConnection
    ? isModelConnected(modelConnection)
    : Boolean(snapshot?.connection.authenticated && !usesCustomProvider)
  const conversationHidden = workbenchFullscreen || projectHomeOpen
  const focusDiscussion = useRef<string | null>(null)
  const actions = useWorkspaceActions({
    project,
    view,
    session: { snapshotRef, command, report, operate, updateSnapshot },
    navigation: {
      selectAgent,
      selectDiscussion,
      clearDiscussionSelection,
      clearDiscussionData,
      clearSentDraft,
      clearSentImages,
      clearSentLinks,
    },
    modal,
    setModal,
    pending,
    setPending,
    workspacePickerOpen,
    settingsBusy,
    closeSettings: settings.close,
    focusDiscussion,
  })
  const instantHome =
    personal &&
    (!discussion ||
      (!discussion.archived && !discussion.messages.length && !actions.pendingMessage))
  const conversation = useConversationLayout({
    ui,
    viewKey: view.scrollKey,
    discussion,
    activities,
    member,
    pending,
    settingsOpen: settings.open,
    evidenceOpen: false,
    evidenceExpanded: false,
    conversationHidden,
    hasTranscript: Boolean(discussion && !instantHome),
    pendingMessageId: actions.pendingMessage?.id,
    focusDiscussion,
    modal,
  })
  const { messageArea, composer, atLatest } = conversation
  const pluginPanel = useConversationPluginPanel(
    discussion?.archived || !viewKey ? '' : JSON.stringify([viewKey, member?.id, view.detailId]),
    composer,
  )
  const unread = useUnreadUpdates({
    snapshot,
    initialReceipts: loadedReceipts.state,
    viewKey,
    displayed: view.displayed,
    visible:
      !settings.open &&
      !modal &&
      !pluginRequest &&
      !agentCreationOpen &&
      !inspected &&
      !conversationHidden,
    atLatest,
    messageArea,
    report,
  })
  const focus = useWorkspaceFocus({
    projectHomeOpen,
    personal,
    discussion,
    viewKey,
    pending,
    settingsOpen: settings.open,
    modalOpen: Boolean(modal) || agentCreationOpen,
    pluginOpen: Boolean(pluginRequest),
    workbenchVisible,
    workbenchMode,
    composer,
    snapshotRef,
    workbench,
  })
  const {
    saveTeam,
    createDiscussion: createWorkspaceDiscussion,
    startInstant,
    rename,
    openProject,
    openRecent,
    openWorkContext,
  } = actions
  const createDiscussion: typeof createWorkspaceDiscussion = async (...args) => {
    if (workbenchFullscreen) workbench.hide()
    await createWorkspaceDiscussion(...args)
    focus.afterDiscussionCreated()
  }
  const revealWorkContext: typeof openWorkContext = (origin) => {
    setDetail(undefined)
    setProjectHomeOpen(false)
    if (workbenchFullscreen) workbench.hide()
    return openWorkContext(origin)
  }
  const routeEvidence = (next: WorkbenchTarget | null): void => {
    if (next?.kind === 'files') workbench.revealFiles(next.path)
    else if (next?.kind === 'changes') workbench.revealGitDiffs()
  }

  useWorkspaceShortcuts({
    tabIds: personal || projectHomeOpen ? [] : tabs.ids,
    projectId: projectHomeOpen ? undefined : project?.id,
    memberId: member?.id,
    pending,
    modal,
    settingsOpen: settings.open,
    settingsBlocked,
    dialogOpen: Boolean(pluginRequest) || agentCreationOpen,
    openSettings: () => settings.show(personal || projectHomeOpen ? 'global' : undefined),
    closeSettings: settings.close,
    openProject,
    createDiscussion,
    selectAgent: selectConversationAgent,
  })

  const preparingPersonal = useRef(false)
  useEffect(() => {
    if (!personal || discussion) {
      preparingPersonal.current = false
      return
    }
    if (
      projectHomeOpen ||
      pending ||
      settings.open ||
      modal ||
      pluginRequest ||
      workspacePickerOpen ||
      settingsBusy ||
      preparingPersonal.current
    )
      return
    preparingPersonal.current = true
    void createWorkspaceDiscussion(false)
  }, [
    projectHomeOpen,
    personal,
    discussion?.id,
    pending,
    settings.open,
    modal,
    pluginRequest,
    workspacePickerOpen,
    settingsBusy,
  ])

  if (!snapshot)
    return (
      <main className="fatal">
        <h1>
          <BrandMark />
        </h1>
        <p>{error ?? 'Opening your local workspace...'}</p>
        {error && <button onClick={() => location.reload()}>Retry</button>}
      </main>
    )

  const { message: displayedError, connection: isConnectionError } = workspaceError(
    error ?? snapshot.settings?.globalError ?? project?.settingsError ?? null,
    snapshot.storageError,
    project?.scanError,
    usesCustomProvider ? null : connectionError,
  )
  const shellStyle: CSSProperties & { '--navigation-width': string; '--workbench-width': string } =
    {
      '--navigation-width': `${layout.navigationWidth}px`,
      '--workbench-width': `${workbench.dimensions.width}px`,
    }
  const settingsPanelError =
    !personal && project && settings.scope === 'repository'
      ? project.settingsError
      : snapshot.settings?.globalError
  // IPC can prefix the same configuration error already visible in the active panel.
  const settingsErrorVisible = Boolean(
    settingsPanelError && displayedError?.endsWith(settingsPanelError),
  )
  const errorBanner = displayedError ? (
    <ErrorBanner
      message={displayedError}
      connection={isConnectionError}
      retry={isConnectionError ? () => void connect() : undefined}
      retrying={connecting}
      dismiss={error ? () => setError(null) : undefined}
    />
  ) : null
  const personalHome =
    personal && (!discussion || (!discussion.archived && !discussion.messages.length))
  const workspaceBlocked = Boolean(modal) || settings.open
  const projectFolderName =
    !projectHomeOpen && project && !personal
      ? project.workspace?.path && project.workspace.path !== project.path
        ? project.workspace.path
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() || project.name
        : project.name
      : undefined

  // Work-area render helpers preserve its original unkeyed host/fragment reconciliation.
  const content = (
    <div className="app-shell" style={shellStyle}>
      <div className="navigation-pane" style={{ width: layout.navigationWidth }}>
        <WorkspaceSidebar
          hasPersonal={Boolean(snapshot.personal)}
          projectHomeOpen={projectHomeOpen}
          browseProjects={() => {
            settings.close()
            const rememberedProjectId =
              personal &&
              !projectHomeOpen &&
              ui.lastProjectId &&
              snapshot.projects.some((item) => item.id === ui.lastProjectId)
                ? ui.lastProjectId
                : null
            if (rememberedProjectId) {
              setProjectHomeOpen(false)
              if (workbenchFullscreen) workbench.hide()
              void command({ type: COMMAND.selectProject, projectId: rememberedProjectId })
              return
            }
            setProjectHomeOpen(true)
          }}
          selectPersonal={async () => {
            const success = await startInstant()
            if (success) {
              setProjectHomeOpen(false)
              settings.changeScope('global')
              if (workbenchFullscreen) workbench.hide()
            }
            return success
          }}
          project={project}
          discussions={
            personal
              ? projectDiscussions.filter((item) => item.messages.length > 0)
              : projectDiscussions
          }
          discussionId={discussion?.id}
          unreadByDiscussion={unread.byDiscussion}
          runs={snapshot.agentRuns}
          approvals={snapshot.approvals ?? []}
          collapsed={layout.sidebarCollapsed}
          toggleCollapsed={layout.toggleSidebar}
          pending={pending}
          createDiscussion={() => {
            settings.close()
            void createDiscussion()
          }}
          selectDiscussion={(id) => {
            setDetail(undefined)
            settings.close()
            if (workbenchFullscreen) workbench.hide()
            selectDiscussion(id)
          }}
          renameDiscussion={rename}
          archiveDiscussion={(item) => setModal({ kind: 'archive', discussionId: item.id })}
          deleteDiscussion={(item) => {
            setError(null)
            setModal(deleteDiscussionModal(item))
          }}
          settingsOpen={settings.open}
          settingsDisabled={settingsBlocked}
          navigationDisabled={settingsBusy || reloadPending}
          settingsButton={settings.trigger}
          openSettings={() => settings.show(personal || projectHomeOpen ? 'global' : undefined)}
          updateAvailable={snapshot.update?.status === UPDATE_STATUS.available}
          updateVersion={snapshot.update?.latest?.version}
        />
        {!layout.sidebarCollapsed && (
          <PaneResizeHandle
            label="Resize project navigation"
            width={layout.navigationWidth}
            minimum={PANE_LIMITS.navigation.minimum}
            maximum={PANE_LIMITS.navigation.maximum}
            side="right"
            resize={layout.setNavigation}
          />
        )}
      </div>
      <main className="workspace" ref={workbench.workspaceRef}>
        <WorkspaceHeader
          title={projectHomeOpen ? 'Project' : personalHome ? 'Instant' : undefined}
          hidden={settings.open}
          workbenchMode={workbenchMode}
          toolsControl={
            !projectHomeOpen &&
            project && (
              <>
                {!personal && (
                  <ProjectTeam
                    key={project.id}
                    project={project}
                    discussion={discussion}
                    panelId={agentPanelId}
                    memberId={member?.id}
                    runs={snapshot.agentRuns}
                    approvals={snapshot.approvals ?? []}
                    unreadByAgent={unread.byAgent}
                    selectAgent={selectConversationAgent}
                    showHistory={(memberId) => {
                      if (discussion) setDetail({ discussionId: discussion.id, memberId })
                    }}
                    disabled={settingsBusy || reloadPending}
                    blocked={settingsBlocked}
                    createBlocked={settingsBlocked && !agentCreationOpen}
                    createAgent={openAgentCreation}
                    manageTeam={showTeam}
                    configureAgent={inspectMember}
                    duplicateAgent={duplicateAgent}
                    saveTemplate={agentCreation.saveTemplate}
                    removeAgent={(target) => {
                      setError(null)
                      setModal(removeAgentModal(project.id, target))
                    }}
                    renameAgent={async (target, name) => {
                      const current = snapshotRef.current?.projects.find((p) => p.id === project.id)
                      if (!current) return false
                      return saveTeam(
                        current.id,
                        {
                          ...current.team,
                          members: current.team.members.map((m) =>
                            m.id === target.id ? { ...m, name } : m,
                          ),
                        },
                        false,
                      )
                    }}
                  />
                )}
                <ToolPicker
                  personal={personal}
                  open={workbench.open}
                  disabled={
                    Boolean(modal) || workspacePickerOpen || Boolean(workbench.closeRequest)
                  }
                />
              </>
            )
          }
          toolHeader={
            workbenchVisible && workbench.imagePreview ? (
              <ImagePreviewHeader
                label={workbench.imagePreview.image.label}
                fullscreen={workbenchFullscreen}
                close={focus.hideWorkbench}
              />
            ) : workbenchVisible ? (
              <WorkbenchTools
                workbench={workbench}
                fullscreen={workbenchFullscreen}
                open={workbench.open}
                hide={focus.hideWorkbench}
              />
            ) : undefined
          }
          projectName={project?.name}
          folderName={projectFolderName}
          folderPath={directory}
          onSwitchProject={
            projectFolderName
              ? () => {
                  settings.close()
                  setProjectHomeOpen(true)
                }
              : undefined
          }
          switchProjectDisabled={settingsBusy || reloadPending || pending}
          workspaceControl={
            !projectHomeOpen &&
            project &&
            !personal &&
            Boolean(discussion) &&
            (Boolean(project.workspace?.repositoryPath) || Boolean(project.scanError)) && (
              <SourceWorkspacePicker
                key={project.id}
                project={project}
                blocked={workspaceBlocked}
                changeOpen={setWorkspacePickerOpen}
                command={command}
              />
            )
          }
          discussion={projectHomeOpen ? undefined : discussion}
        />
        {!settings.open && errorBanner}
        {!settings.open && !projectHomeOpen && addedMember && (
          <div className="discussion-notice" role="status">
            <span className="truncate">Added {addedMember.name} to Project Team</span>
            {discussion && !discussion.archived && (
              <button
                className="text-link"
                onClick={() => {
                  setAdded(undefined)
                  selectConversationAgent(addedMember.id)
                }}
              >
                Ask {addedMember.name}
              </button>
            )}
            <button
              aria-label="Dismiss member notification"
              className="icon-button"
              onClick={() => setAdded(undefined)}
            >
              ×
            </button>
          </div>
        )}
        {renderWorkspaceSettings({
          snapshot,
          project: personal ? undefined : project,
          personal,
          backLabel: projectHomeOpen ? 'Back to Project' : undefined,
          settings,
          appearance,
          settingsBusy,
          reloadPending,
          setReloadPending,
          setSettingsBusy,
          session: { command, operate, updateSnapshot },
          actions: { saveTeam, openWorkContext: revealWorkContext },
          bindTeamDraft,
          createAgent: openAgentCreation,
          createdMemberId: agentCreation.createdMemberId,
          selectedMemberRequest: agentCreation.selectedMemberRequest,
          errorBanner: settings.open && !settingsErrorVisible ? errorBanner : null,
        })}
        <RecentWorkspaces
          recent={snapshot.recentWorkspaces ?? []}
          active={projectHomeOpen && !settings.open}
          pending={pending || settingsBusy || reloadPending}
          activePath={directory}
          openProject={openProject}
          openRecent={async (id) => {
            const success = await openRecent(id)
            if (success) {
              const latest = snapshotRef.current
              const opened = latest?.projects.find((item) => item.id === latest.activeProjectId)
              if (opened) setRecentTarget(projectDirectory(opened))
              setProjectHomeOpen(false)
            }
            return success
          }}
          removeRecent={(id) => command({ type: COMMAND.removeRecentWorkspace, id })}
        />
        {renderWorkspaceBody({
          pluginPanel,
          updateSnapshot,
          snapshot,
          project,
          view,
          navigation,
          conversation,
          workbench,
          unread,
          actions: { ...actions, createDiscussion, openWorkContext: revealWorkContext },
          session: { command, report },
          display: {
            settingsOpen: settings.open,
            projectHomeOpen,
            personal,
            instantHome,
            pending,
            personalConnected,
            workbenchVisible,
            workbenchFullscreen,
            workbenchMode,
          },
          bindAgentDraft,
          workspacePicker:
            !projectHomeOpen && project && !personal && !project.scanError
              ? (branch) => (
                  <SourceWorkspacePicker
                    project={project}
                    branch={branch}
                    className="source-workspace-button git-branch-label"
                    blocked={workspaceBlocked}
                    changeOpen={setWorkspacePickerOpen}
                    command={command}
                  />
                )
              : undefined,
          openExternal,
          openAgent: (id, call) => {
            if (discussion)
              setDetail({ discussionId: discussion.id, memberId: id, callId: call?.id })
          },
          reply: selectConversationAgent,
          closeDetail: () => setDetail(undefined),
          saveTemplate: agentCreation.saveTemplate,
          configureAgent,
          runWorkspaceCommand: async (value) => {
            updateSnapshot(await window.cohort.command(value))
            setError(null)
          },
          openWorkspacePicker: () => {
            if (!project || personal) return
            void command({ type: COMMAND.refresh, projectId: project.id }).then(() =>
              setWorkspacePickerOpen(true),
            )
          },
          showModelConnections: () => showModelConnections(),
          agentPanel:
            !personal && !projectHomeOpen
              ? { id: agentPanelId, profile: inspectMember }
              : undefined,
          routeEvidence,
        })}
      </main>
      {!projectHomeOpen && project && !personal && workspacePickerOpen && (
        <SourceWorkspaceDialog
          key={project.id}
          project={project}
          open={workspacePickerOpen}
          changeOpen={setWorkspacePickerOpen}
          blocked={workspaceBlocked}
          runCommand={async (value) => {
            updateSnapshot(await window.cohort.command(value))
            setError(null)
          }}
        />
      )}
      {project && inspected && (
        <MemberSheet
          key={inspected.id}
          suspended={settings.open || Boolean(pluginRequest)}
          member={inspected}
          project={project}
          connection={snapshot.connection}
          toolCatalog={snapshot.toolCatalog}
          run={snapshot.agentRuns?.find(
            (r) => r.projectId === project.id && r.memberId === inspected.id,
          )}
          save={async (team, risk) => {
            const ok = await saveTeam(project.id, team, risk)
            if (ok) setProfile(undefined)
            return ok
          }}
          {...bindSheetDraft(project, inspected)}
          close={() => setProfile(undefined)}
          reply={
            discussion && !discussion.archived
              ? () => selectConversationAgent(inspected.id)
              : undefined
          }
        />
      )}
      <WorkspaceDialogs
        snapshot={snapshot}
        workbench={workbench}
        modal={modal}
        error={error}
        pending={pending}
        changeModal={setModal}
        submitModal={actions.submitModal}
        pluginRequest={pluginRequest}
        closePlugin={pluginDialogs.close}
        updateSnapshot={updateSnapshot}
        report={report}
        agentProjectId={agentCreation.agentProjectId}
        agentDraft={agentCreation.agentDraft}
        chooseTemplate={agentCreation.chooseTemplate}
        openLibrary={agentCreation.openLibrary}
        changeAgent={agentCreation.changeAgent}
        configureAgentProvider={agentCreation.configureAgentProvider}
        closeAgent={agentCreation.closeAgent}
        agentCreated={agentCreation.agentCreated}
      />
    </div>
  )
  return (
    <WorkspaceProviders
      profiles={snapshot.providers}
      connections={snapshot.modelConnections}
      refreshModels={refreshProviderModels}
      manageModels={showModelConnections}
      plugins={{
        entries: snapshot.settings?.global.plugins,
        checks: snapshot.pluginChecks,
        add: pluginDialogs.add,
        enable: (id, target) => command({ type: COMMAND.useLibraryPlugin, id, target }),
        enableAll: (ids, target) => command({ type: COMMAND.useAgentPlugins, ids, target }),
        importFromTools: pluginDialogs.importFromTools,
        update: pluginDialogs.update,
        manage: managePlugins,
      }}
    >
      {content}
    </WorkspaceProviders>
  )
}
