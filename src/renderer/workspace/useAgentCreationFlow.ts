import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { Project, TeamMember, WorkspaceSnapshot } from '../../shared/contracts'
import type { useSettingsNavigation } from '../settings/useSettingsNavigation'
import { duplicateAgentDraft, newAgentDraft } from '../team/team-editor'

export interface AgentDraft {
  member: TeamMember
  title?: string
  libraryAction?: 'choose' | 'save'
  skipped?: string[]
}

interface Options {
  project: Project | undefined
  personal: boolean
  settings: Pick<
    ReturnType<typeof useSettingsNavigation>,
    'open' | 'show' | 'close' | 'changeCategory'
  >
  snapshotRef: RefObject<WorkspaceSnapshot | null>
  selectAgent(memberId: string): void
  selectConversationAgent(memberId: string): void
}

export function useAgentCreationFlow({
  project,
  personal,
  settings,
  snapshotRef,
  selectAgent,
  selectConversationAgent,
}: Options) {
  const [agentProjectId, setAgentProjectId] = useState<string>()
  const [agentDraft, setAgentDraft] = useState<AgentDraft>()
  const [agentProviderSetup, setAgentProviderSetup] = useState<'requested' | 'open' | null>(null)
  const [manageLibrary, setManageLibrary] = useState(false)
  useEffect(() => {
    if (!manageLibrary) return
    settings.show('global')
    settings.changeCategory('agents')
    setManageLibrary(false)
  }, [manageLibrary, settings.show, settings.changeCategory])
  const [createdAgent, setCreatedAgent] = useState<{ projectId: string; memberId: string }>()
  const [configuredAgent, setConfiguredAgent] = useState<{
    projectId: string
    memberId: string
    requestId: number
  }>()
  const agentCreationOpen = Boolean(agentProjectId) && !agentProviderSetup

  useEffect(() => {
    if (agentProviderSetup === 'requested') {
      settings.show('global')
      settings.changeCategory('providers')
      setAgentProviderSetup('open')
    } else if (agentProviderSetup === 'open' && !settings.open) {
      setAgentProviderSetup(null)
    }
  }, [agentProviderSetup, settings.open, settings.show, settings.changeCategory])

  const openAgentCreation = (): void => {
    if (agentProjectId) {
      settings.close()
      return
    }
    if (!project || personal) return
    const member = newAgentDraft(project.team)
    const hasTemplates = snapshotRef.current?.settings?.global.agentTemplates?.length
    setAgentDraft({ member, libraryAction: hasTemplates ? 'choose' : undefined })
    setAgentProjectId(project.id)
  }

  const duplicateAgent = (source: TeamMember): void => {
    if (agentProjectId || !project || personal) return
    const member = duplicateAgentDraft(project.team, source)
    setAgentDraft({ member, title: 'Duplicate Agent' })
    setAgentProjectId(project.id)
  }

  const configureAgent = useCallback(
    (memberId: string, source?: HTMLElement) => {
      if (!project || personal) return
      setConfiguredAgent((current) => ({
        projectId: project.id,
        memberId,
        requestId: (current?.requestId ?? 0) + 1,
      }))
      settings.show('repository', source)
    },
    [personal, project, settings.show],
  )

  const changeAgent = (member: TeamMember): void => {
    setAgentDraft((current) => current && { ...current, member })
  }

  const configureAgentProvider = (): void => {
    setAgentProviderSetup('requested')
  }

  const closeAgent = (): void => {
    setAgentProjectId(undefined)
    setAgentDraft(undefined)
    setAgentProviderSetup(null)
  }

  const agentCreated = (memberId: string): void => {
    if (!agentProjectId) return
    setCreatedAgent({ projectId: agentProjectId, memberId })
    if (snapshotRef.current?.activeProjectId !== agentProjectId) return
    if (settings.open) selectAgent(memberId)
    else selectConversationAgent(memberId)
  }

  return {
    agentProjectId: agentCreationOpen ? agentProjectId : undefined,
    agentDraft,
    agentCreationOpen,
    createdMemberId: createdAgent?.projectId === project?.id ? createdAgent?.memberId : undefined,
    selectedMemberRequest: configuredAgent?.projectId === project?.id ? configuredAgent : undefined,
    openAgentCreation,
    saveTemplate(member: TeamMember) {
      if (!project || personal || agentProjectId) return
      setAgentDraft({ member, libraryAction: 'save' })
      setAgentProjectId(project.id)
    },
    chooseTemplate(member: TeamMember, skipped: string[]) {
      setAgentDraft({ member, skipped })
    },
    openLibrary() {
      closeAgent()
      setManageLibrary(true)
    },
    duplicateAgent,
    configureAgent,
    changeAgent,
    configureAgentProvider,
    closeAgent,
    agentCreated,
  }
}
