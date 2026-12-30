import type { Dispatch, SetStateAction } from 'react'
import type { TeamMember, WorkspaceSnapshot } from '../../shared/contracts'
import { AddPluginDialog } from '../plugins/AddPluginDialog'
import { ImportFromToolsDialog } from '../plugins/ImportFromToolsDialog'
import { PluginUpdateDialog } from '../plugins/PluginUpdateDialog'
import type { PluginRequest } from '../plugins/usePluginDialogs'
import { TerminalCloseDialog } from '../workbench/TerminalCloseDialog'
import type { Workbench } from '../workbench/useWorkbench'
import type { WorkspaceModal as Modal } from './modal-commands'
import type { useWorkspaceActions } from './useWorkspaceActions'
import { WorkspaceModal } from './WorkspaceModal'
import { CreateAgentDialog } from '../team/CreateAgentDialog'
import { AgentTemplatePicker, TemplateEditor, templateFromMember } from '../team/AgentLibrary'
import type { AgentDraft } from './useAgentCreationFlow'

export function WorkspaceDialogs({
  snapshot,
  workbench,
  modal,
  error,
  pending,
  changeModal,
  submitModal,
  pluginRequest,
  closePlugin,
  updateSnapshot,
  report,
  agentProjectId,
  agentCreated,
  closeAgent,
  agentDraft,
  chooseTemplate,
  openLibrary,
  changeAgent,
  configureAgentProvider,
}: {
  snapshot: WorkspaceSnapshot
  workbench: Workbench
  modal: Modal | null
  error: string | null
  pending: boolean
  changeModal: Dispatch<SetStateAction<Modal | null>>
  submitModal: ReturnType<typeof useWorkspaceActions>['submitModal']
  pluginRequest: PluginRequest | null
  closePlugin(restoreFocus?: boolean): void
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  report(error: unknown): void
  agentProjectId?: string
  agentCreated(memberId: string): void
  closeAgent(): void
  agentDraft?: AgentDraft
  chooseTemplate(member: TeamMember, skipped: string[]): void
  openLibrary(): void
  changeAgent(member: TeamMember): void
  configureAgentProvider(): void
}) {
  const agentProject = snapshot.projects.find((project) => project.id === agentProjectId)
  return (
    <>
      {agentProject && agentDraft?.libraryAction === 'save' && (
        <TemplateEditor
          snapshot={snapshot}
          updateSnapshot={updateSnapshot}
          initial={() => templateFromMember(agentProject.team, agentDraft.member)}
          close={closeAgent}
        />
      )}
      {agentProject && agentDraft?.libraryAction === 'choose' && (
        <AgentTemplatePicker
          snapshot={snapshot}
          team={agentProject.team}
          member={agentDraft.member}
          choose={chooseTemplate}
          manage={openLibrary}
          close={closeAgent}
        />
      )}
      {agentProject && agentDraft && !agentDraft.libraryAction && (
        <CreateAgentDialog
          skipped={agentDraft.skipped}
          key={agentProject.id}
          project={agentProject}
          snapshot={snapshot}
          updateSnapshot={updateSnapshot}
          created={agentCreated}
          close={closeAgent}
          member={agentDraft.member}
          change={changeAgent}
          configureProvider={configureAgentProvider}
          title={agentDraft.title}
          suspended={Boolean(pluginRequest)}
        />
      )}
      {workbench.closeRequest && <TerminalCloseDialog workbench={workbench} />}
      {modal && (
        <WorkspaceModal
          modal={modal}
          error={error}
          pending={pending}
          change={changeModal}
          submit={submitModal}
        />
      )}
      {pluginRequest?.type === 'tools' ? (
        <ImportFromToolsDialog
          key={`tools:${pluginRequest.projectId ?? ''}`}
          projectId={pluginRequest.projectId}
          kind={pluginRequest.kind}
          configure={pluginRequest.configure}
          target={pluginRequest.target}
          mode={pluginRequest.mode}
          snapshot={snapshot}
          updateSnapshot={updateSnapshot}
          reportError={report}
          close={closePlugin}
        />
      ) : pluginRequest?.type === 'update' ? (
        <PluginUpdateDialog
          key={`update:${pluginRequest.pluginId ?? ''}`}
          pluginId={pluginRequest.pluginId}
          snapshot={snapshot}
          close={closePlugin}
          reportError={report}
        />
      ) : (
        pluginRequest && (
          <AddPluginDialog
            key={`${pluginRequest.type}:${pluginRequest.target?.projectId ?? ''}:${pluginRequest.target?.memberId ?? ''}`}
            {...pluginRequest}
            snapshot={snapshot}
            updateSnapshot={updateSnapshot}
            close={closePlugin}
          />
        )
      )}
    </>
  )
}
