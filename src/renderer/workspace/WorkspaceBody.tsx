import { FolderOpen } from 'lucide-react'
import { callExecution } from '../conversation/agent-calls'
import type { ReactNode } from 'react'
import type {
  Project,
  Activity,
  Message,
  TeamMember,
  WorkspaceCommand,
  WorkspaceSnapshot,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { isModelConnected } from '../../shared/model-connections'
import { workspaceContexts } from '../../shared/personal'
import type { WorkbenchMode } from '../../shared/workbench'
import { ConversationImages } from '../conversation/ConversationImage'
import { renderConversationComposer } from '../conversation/ConversationComposer'
import { renderConversationMessages } from '../conversation/ConversationMessages'
import { ConversationUpdates } from '../conversation/ConversationUpdates'
import { UsageSummary } from '../conversation/UsageSummary'
import type { useAgentDraftCache } from '../conversation/useAgentDraftCache'
import type { useConversationLayout } from '../conversation/useConversationLayout'
import type { useUnreadUpdates } from '../conversation/useUnreadUpdates'
import { AgentSettingsControls } from '../team/AgentSettingsControls'
import { WorkbenchPanel } from '../workbench/WorkbenchPanel'
import type { Workbench } from '../workbench/useWorkbench'
import { ApprovalQueue } from './ApprovalQueue'
import type { WorkbenchTarget } from '../workbench/navigation'
import { PersonalHome } from './PersonalHome'
import { ProjectActivity } from './ProjectActivity'
import { ProjectStartup } from './ProjectStartup'
import { ToolPermissionsControl } from './ToolPermissionsControl'
import type { useWorkspaceActions } from './useWorkspaceActions'
import type { useWorkspaceNavigation } from './useWorkspaceNavigation'
import type { useWorkspaceSession } from './useWorkspaceSession'
import type { useWorkspaceView } from './useWorkspaceView'
import { ConversationPluginCard } from '../plugins/ConversationPluginCard'
import { AddPluginDialog } from '../plugins/AddPluginDialog'
import { McpCredentialsPanel } from '../plugins/McpCredentialsPanel'
import type { useConversationPluginPanel } from '../plugins/useConversationPluginPanel'

interface Options {
  snapshot: WorkspaceSnapshot
  project: Project | undefined
  view: ReturnType<typeof useWorkspaceView>
  navigation: ReturnType<typeof useWorkspaceNavigation>
  conversation: ReturnType<typeof useConversationLayout>
  workbench: Workbench
  unread: Pick<ReturnType<typeof useUnreadUpdates>, 'current' | 'unreadIds'>
  actions: Pick<
    ReturnType<typeof useWorkspaceActions>,
    | 'answers'
    | 'setAnswers'
    | 'createDiscussion'
    | 'openWorkContext'
    | 'openProject'
    | 'respond'
    | 'send'
    | 'changeQuote'
    | 'quotedMessage'
    | 'pendingMessage'
    | 'sendingHere'
    | 'saveTeam'
  >
  session: Pick<ReturnType<typeof useWorkspaceSession>, 'command' | 'report'>
  display: {
    settingsOpen: boolean
    projectHomeOpen: boolean
    personal: boolean
    instantHome: boolean
    pending: boolean
    personalConnected: boolean
    workbenchVisible: boolean
    workbenchFullscreen: boolean
    workbenchMode: WorkbenchMode | undefined
  }
  bindAgentDraft: ReturnType<typeof useAgentDraftCache>
  workspacePicker?(branch: string | null | undefined): ReactNode
  openExternal(href: string): void
  openAgent(memberId: string, call?: Activity): void
  reply(id: string, message?: Message): void
  closeDetail(): void
  saveTemplate?(member: TeamMember): void
  configureAgent?(memberId: string, source?: HTMLElement): void
  runWorkspaceCommand(command: WorkspaceCommand): Promise<void>
  openWorkspacePicker(): void
  showModelConnections(): void
  agentPanel?: { id: string; profile(id: string): void }
  routeEvidence(view: WorkbenchTarget | null): void
  pluginPanel: ReturnType<typeof useConversationPluginPanel>
  updateSnapshot(snapshot: WorkspaceSnapshot): void
}

export function renderWorkspaceBody({
  snapshot,
  project,
  view,
  navigation,
  conversation,
  workbench,
  unread,
  actions,
  session,
  display,
  bindAgentDraft,
  workspacePicker,
  openExternal,
  openAgent,
  reply,
  closeDetail,
  saveTemplate,
  configureAgent,
  runWorkspaceCommand,
  openWorkspacePicker,
  showModelConnections,
  agentPanel,
  routeEvidence,
  pluginPanel,
  updateSnapshot,
}: Options) {
  const {
    projectDiscussions,
    discussion,
    member,
    run,
    messages,
    viewKey,
    activities,
    draft,
    images,
    links,
    usesCustomProvider,
    imageGuidance,
  } = view
  const { rememberScroll, changeDraft, changeImages, changeLinks } = navigation
  const { messageArea, composer, atLatest, trackScroll, jumpToLatest } = conversation
  const {
    answers,
    setAnswers,
    createDiscussion,
    openWorkContext: revealWorkContext,
    openProject,
    respond,
    send,
    pendingMessage,
    sendingHere,
    saveTeam,
  } = actions
  const { command, report } = session
  const {
    settingsOpen,
    projectHomeOpen,
    personal,
    instantHome,
    pending,
    personalConnected,
    workbenchVisible,
    workbenchFullscreen,
    workbenchMode,
  } = display
  const activeApprovals = snapshot.approvals ?? []
  const review = pluginPanel.panel
  const pluginControls =
    review &&
    (review.request.type === 'credentials' ? (
      <McpCredentialsPanel
        key={review.activityId}
        activityId={review.activityId}
        panelId={pluginPanel.id}
        plugin={review.request.plugin}
        snapshot={snapshot}
        updateSnapshot={updateSnapshot}
        close={pluginPanel.close}
      />
    ) : (
      <AddPluginDialog
        key={review.activityId}
        type={review.request.proposal.type === 'skill' ? 'skill' : 'mcp'}
        target={review.request.target}
        setup={{
          id: review.activityId,
          proposal: review.request.proposal,
          panelId: pluginPanel.id,
        }}
        snapshot={snapshot}
        updateSnapshot={updateSnapshot}
        close={pluginPanel.close}
      />
    ))
  return (
    <div
      hidden={settingsOpen}
      data-inactive={projectHomeOpen || undefined}
      inert={projectHomeOpen}
      aria-hidden={projectHomeOpen || undefined}
      data-workbench-mode={workbenchMode}
      className="workspace-body"
    >
      <div
        className="work-area"
        id={agentPanel?.id}
        role={agentPanel ? 'region' : undefined}
        aria-label={agentPanel ? 'Discussion' : undefined}
      >
        {instantHome ? (
          <PersonalHome
            pending={pending}
            ready={Boolean(discussion)}
            startChat={() => void createDiscussion()}
          />
        ) : !project ? (
          <section className="welcome">
            <span className="eyebrow">A focused place to work</span>
            <h1>
              One project.
              <br />
              Room for every topic.
            </h1>
            <p>
              Open an existing repository to discuss its code with your Agent Team. Changes happen
              directly in the selected workspace and follow configured tool permissions.
            </p>
            <button className="primary" onClick={openProject}>
              <FolderOpen size={16} />
              Open a project
            </button>
          </section>
        ) : !discussion ? (
          <ProjectStartup
            key={project.path}
            project={project}
            discussions={projectDiscussions}
            pending={pending}
            createDiscussion={createDiscussion}
            selectDiscussion={(id) => navigation.selectDiscussion(id)}
            runCommand={runWorkspaceCommand}
            openWorkspacePicker={openWorkspacePicker}
          />
        ) : (
          <div className="conversation-history">
            {view.detailId && (
              <div className="discussion-notice">
                <button type="button" className="text-link" onClick={closeDetail}>
                  ← Back to discussion · Viewing{' '}
                  {project.team.members.find((m) => m.id === view.detailId)?.name}
                </button>
                {view.scopedCall && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => openAgent(view.detailId!)}
                  >
                    All member history
                  </button>
                )}
              </div>
            )}
            <ConversationImages.Provider value={workbench.conversationImages}>
              {renderConversationMessages({
                project,
                discussion,
                member,
                messages,
                pendingMessage,
                activities,
                emptyDetail: view.scopedCall && !messages.length && !activities.length,
                unreadCall: (activity, id) => {
                  if (!unread.unreadIds.size) return false
                  const run = callExecution(activity, id, snapshot.executions)
                  return Boolean(
                    run &&
                    (unread.unreadIds.has(`message:${run.inputMessageId}`) ||
                      run.messageIds.some((key) => unread.unreadIds.has(`message:${key}`)) ||
                      snapshot.activities.some(
                        (a) => a.runId === run.id && unread.unreadIds.has(`activity:${a.id}`),
                      )),
                  )
                },
                toolCatalog: snapshot.toolCatalog,
                pluginCard: (activity) => (
                  <ConversationPluginCard
                    key={activity.id}
                    activity={activity}
                    project={project}
                    snapshot={snapshot}
                    archived={discussion.archived}
                    actions={{
                      review: pluginPanel.review,
                      repair: pluginPanel.repair,
                      panelId: pluginPanel.id,
                      panelActivityId: review?.activityId,
                      updateSnapshot,
                    }}
                  />
                ),
                runtimeActivity: (
                  <ProjectActivity
                    project={project}
                    runs={snapshot.agentRuns ?? []}
                    approvals={activeApprovals}
                    discussions={snapshot.discussions}
                    open={(origin) => void revealWorkContext(origin)}
                  />
                ),
                usage: (
                  <UsageSummary
                    executions={snapshot.executions}
                    discussionId={discussion.id}
                    members={project.team.members}
                  />
                ),
                messageArea,
                rememberScroll: (position) => {
                  if (trackScroll()) rememberScroll(view.scrollKey, position)
                },
                openExternal,
                openAgent,
                profile: agentPanel?.profile,
                reply: agentPanel && !discussion.archived ? reply : undefined,
                saveTemplate,
                configureAgent,
                changeDraft: discussion.archived
                  ? undefined
                  : (content) => {
                      changeDraft(viewKey, draft.trim() ? `${draft}\n\n${content}` : content)
                      composer.current?.focus()
                    },
              })}
            </ConversationImages.Provider>
            {!atLatest && <ConversationUpdates count={unread.current} jump={jumpToLatest} />}
          </div>
        )}
      </div>
      <div className="conversation-dock">
        <span className="sr-only" role="status">
          {pendingMessage ? 'Sending message…' : ''}
        </span>
        <ApprovalQueue
          approvals={activeApprovals}
          discussions={snapshot.discussions}
          projects={workspaceContexts(snapshot)}
          drafts={answers}
          changeDraft={(id, next) => setAnswers((current) => ({ ...current, [id]: next }))}
          openDiscussion={(approval) => void revealWorkContext(approval)}
          respond={respond}
          focusComposer={() => composer.current?.focus()}
        />
        {project &&
          discussion &&
          !discussion.archived &&
          renderConversationComposer({
            project,
            discussion,
            member,
            run,
            selectRecipient: reply,
            quote: actions.quotedMessage,
            changeQuote: actions.changeQuote,
            previousReply: !personal && !view.detailId ? view.lastReply : undefined,
            runs: snapshot.agentRuns,
            authenticated: personal ? personalConnected : snapshot.connection.authenticated,
            requiresCopilot: personal || !usesCustomProvider,
            disconnectedAccount: view.disconnectedAccount,
            pluginPanel: pluginControls,
            connectProvider:
              personal &&
              !personalConnected &&
              !snapshot.connection.authenticated &&
              !snapshot.providers?.length &&
              !snapshot.modelConnections?.some(isModelConnected)
                ? showModelConnections
                : undefined,
            agentSettings: member && (
              <AgentSettingsControls
                project={project}
                member={member}
                connection={snapshot.connection}
                run={run}
                toolCatalog={snapshot.toolCatalog}
                {...bindAgentDraft(project, member)}
                save={(team, risk) => saveTeam(project.id, team, risk)}
              />
            ),
            permissionControl: (
              <ToolPermissionsControl
                key={`${project.id}:${discussion.id}`}
                project={project}
                discussion={discussion}
                policies={snapshot.toolPolicies ?? []}
                command={command}
              />
            ),
            draft: sendingHere ? '' : draft,
            pending,
            sending: sendingHere,
            composer,
            changeDraft: (content) => changeDraft(viewKey, content),
            send: (override) => {
              if (view.detailId) closeDetail()
              return send(override)
            },
            createDiscussion,
            command,
            setEvidence: routeEvidence,
            images: sendingHere ? undefined : images,
            imageGuidance: sendingHere ? null : imageGuidance,
            changeImages: (update) => changeImages(viewKey, update),
            links: sendingHere ? [] : links,
            changeLinks: (update) => changeLinks(viewKey, update),
          })}
      </div>
      <WorkbenchPanel
        project={project}
        workbench={workbench}
        terminalFontFamily={snapshot.settings?.global.terminalFontFamily ?? null}
        visible={workbenchVisible && !settingsOpen}
        fullscreen={workbenchFullscreen}
        workspacePicker={workspacePicker}
        refresh={() =>
          project
            ? command({ type: COMMAND.refresh, projectId: project.id })
            : Promise.resolve(false)
        }
        refreshGit={async () => {
          if (!project) throw new Error('No project is selected.')
          updateSnapshot(
            await window.cohort.command({ type: COMMAND.refresh, projectId: project.id }),
          )
        }}
        report={report}
      />
    </div>
  )
}
