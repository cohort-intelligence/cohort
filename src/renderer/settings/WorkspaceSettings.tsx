import type { WorkspaceSnapshot } from '../../shared/contracts'
import { UPDATE_STATUS } from '../../shared/app-updates'
import { COMMAND } from '../../shared/command-types'

import { TeamPanel } from '../team/TeamPanel'
import { AgentLibrary } from '../team/AgentLibrary'

import { useTeamDraftCache } from '../team/useTeamDraftCache'

import { useWorkspaceSession } from '../workspace/useWorkspaceSession'

import { useAppearance } from '../workspace/useAppearance'

import { ProvidersManager } from '../providers/ProvidersManager'

import { AboutSection } from './AboutSection'
import { SettingsPage } from './SettingsPage'
import { useSettingsNavigation } from './useSettingsNavigation'

import { PluginsManager } from '../plugins/PluginsManager'

import type { Project } from '../../shared/contracts'
import type { useWorkspaceActions } from '../workspace/useWorkspaceActions'
import type { ReactNode } from 'react'
interface WorkspaceSettingsProps {
  snapshot: WorkspaceSnapshot
  project?: Project
  settings: ReturnType<typeof useSettingsNavigation>
  appearance: ReturnType<typeof useAppearance>
  settingsBusy: boolean
  reloadPending: boolean
  setReloadPending(pending: boolean): void
  setSettingsBusy(busy: boolean): void
  session: Pick<ReturnType<typeof useWorkspaceSession>, 'command' | 'operate' | 'updateSnapshot'>
  actions: Pick<ReturnType<typeof useWorkspaceActions>, 'saveTeam' | 'openWorkContext'>
  bindTeamDraft: ReturnType<typeof useTeamDraftCache>
  errorBanner?: ReactNode
  personal?: boolean
  backLabel?: string
  createAgent(): void
  createdMemberId?: string
  selectedMemberRequest?: { memberId: string; requestId: number }
}
export function renderWorkspaceSettings({
  snapshot,
  project,
  settings,
  appearance,
  settingsBusy,
  reloadPending,
  setReloadPending,
  setSettingsBusy,
  session,
  actions,
  bindTeamDraft,
  errorBanner,
  personal,
  backLabel,
  createAgent,
  createdMemberId,
  selectedMemberRequest,
}: WorkspaceSettingsProps) {
  const { command, operate, updateSnapshot } = session
  const { saveTeam, openWorkContext } = actions
  const activeApprovals = snapshot.approvals
  const global = !project || settings.scope === 'global'
  return (
    <SettingsPage
      navigation={settings}
      personal={personal}
      backLabel={backLabel}
      errorBanner={errorBanner}
      appearance={appearance}
      terminalFontFamily={snapshot.settings?.global.terminalFontFamily ?? null}
      saveTerminalFont={(terminalFontFamily) =>
        command({ type: COMMAND.saveTerminalFont, terminalFontFamily })
      }
      project={project}
      globalPath={snapshot.settings?.globalPath}
      globalError={snapshot.settings?.globalError}
      busy={settingsBusy || reloadPending}
      reloadPending={reloadPending}
      reloadGlobal={() => {
        setReloadPending(true)
        void command({ type: COMMAND.reloadSettings }).finally(() => setReloadPending(false))
      }}
      reloadRepository={() => {
        if (!project) return
        setReloadPending(true)
        void command({
          type: COMMAND.reloadSettings,
          projectId: project.id,
        }).finally(() => setReloadPending(false))
      }}
      running={snapshot.agentRuns?.length ?? 0}
      approvals={activeApprovals.length}
      returnToActivity={() => {
        const origin = activeApprovals[0] ?? snapshot.agentRuns?.[0]
        settings.close()
        if (origin) void openWorkContext(origin)
      }}
      providers={
        <ProvidersManager
          open={settings.open && global && settings.category === 'providers'}
          snapshot={snapshot}
          updateSnapshot={updateSnapshot}
          busyChanged={setSettingsBusy}
        />
      }
      agents={
        settings.open &&
        global &&
        settings.category === 'agents' && (
          <AgentLibrary snapshot={snapshot} updateSnapshot={updateSnapshot} />
        )
      }
      plugins={
        settings.open &&
        global &&
        settings.category === 'plugins' && (
          <PluginsManager
            tab={settings.libraryTab}
            changeTab={settings.setLibraryTab}
            snapshot={snapshot}
            updateSnapshot={updateSnapshot}
            busyChanged={setSettingsBusy}
          />
        )
      }
      updateAvailable={snapshot.update?.status === UPDATE_STATUS.available}
      updateVersion={snapshot.update?.latest?.version}
      about={
        settings.open &&
        global &&
        settings.category === 'about' && (
          <AboutSection
            appInfo={snapshot.appInfo}
            update={snapshot.update}
            checkForUpdatesOnStartup={snapshot.settings?.global.checkForUpdatesOnStartup ?? true}
            globalError={snapshot.settings?.globalError}
            busy={settingsBusy || reloadPending}
            onCheckForUpdates={async () => {
              await operate(async () => updateSnapshot(await window.cohort.checkForUpdates()))
            }}
            onToggleCheckOnStartup={(checkForUpdatesOnStartup) =>
              command({ type: COMMAND.saveUpdateCheck, checkForUpdatesOnStartup })
            }
          />
        )
      }
      team={
        project && (
          <TeamPanel
            key={project.id}
            project={project}
            connection={snapshot.connection}
            toolCatalog={snapshot.toolCatalog}
            createAgent={createAgent}
            createdMemberId={settings.open && !global ? createdMemberId : undefined}
            selectedMemberRequest={settings.open && !global ? selectedMemberRequest : undefined}
            {...bindTeamDraft(project)}
            save={(team, risk) => saveTeam(project.id, team, risk)}
            importTeam={() =>
              operate(async () => updateSnapshot(await window.cohort.importTeam(project.id)))
            }
            exportTeam={() => operate(() => window.cohort.exportTeam(project.id))}
          />
        )
      }
    />
  )
}
