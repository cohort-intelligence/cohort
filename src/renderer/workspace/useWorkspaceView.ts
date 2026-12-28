import { useMemo } from 'react'

import type { WorkspaceSnapshot } from '../../shared/contracts'

import { agentMessages, agentTabs, conversationKey } from '../../shared/tabs'

import { effectiveModel, effectiveProvider } from '../../shared/agent-settings'
import { providerLabel, providerRuntime } from '../../shared/provider-runtime'
import { isNativeAccountProvider } from '../../shared/model-provider'

import { runtimeImageGuidance, resolveProvider } from '../providers/provider-settings'
import { catalogModel, providerModelConnection } from '../../shared/model-connections'

import type { Project } from '../../shared/contracts'
import type { WorkspaceView } from '../../shared/tabs'
import { isPersonal } from '../../shared/personal'
export function useWorkspaceView(
  snapshot: WorkspaceSnapshot | null,
  project: Project | undefined,
  ui: WorkspaceView,
) {
  const projectDiscussions =
    snapshot?.discussions.filter((item) => item.projectId === project?.id) ?? []
  const selection = project ? ui.projects[project.id] : undefined
  const discussion =
    projectDiscussions.find((item) => item.id === selection?.discussionId) ??
    (isPersonal(project)
      ? projectDiscussions.find((item) => !item.archived && !item.messages.length)
      : undefined)
  const tabs = agentTabs(project?.team.members ?? [], selection?.memberId)
  const member = project?.team.members.find((item) => item.id === tabs.activeId)
  const run = snapshot?.agentRuns?.find(
    (item) => item.projectId === project?.id && item.memberId === member?.id,
  )
  const messages = useMemo(
    () => (discussion && member ? agentMessages(discussion, member.id) : []),
    [discussion, member?.id],
  )
  const viewKey =
    project && discussion && member ? conversationKey(project.id, discussion.id, member.id) : ''
  const activities = useMemo(
    () =>
      snapshot?.activities.filter(
        (item) =>
          item.projectId === project?.id &&
          item.discussionId === discussion?.id &&
          item.memberId === member?.id,
      ) ?? [],
    [snapshot?.activities, project?.id, discussion?.id, member?.id],
  )
  const draft = ui.drafts[viewKey] ?? ''
  const images = ui.imageDrafts?.[viewKey] ?? []
  const links = ui.linkDrafts?.[viewKey] ?? []
  const provider = project && member ? effectiveProvider(project.team, member) : undefined
  const usesCustomProvider = Boolean(provider && provider.type !== 'copilot')
  const definition = provider ? resolveProvider(provider, snapshot?.providers ?? []) : null
  const source = provider
    ? providerModelConnection(provider, snapshot?.providers ?? [], snapshot?.modelConnections ?? [])
    : undefined
  const model =
    project && member
      ? catalogModel(
          source?.models ?? (!usesCustomProvider ? (snapshot?.connection.models ?? []) : []),
          effectiveModel(project.team, member),
        )
      : undefined
  const imageGuidance = runtimeImageGuidance(
    definition ? providerRuntime(definition) : undefined,
    images,
    model,
  )
  return {
    projectDiscussions,
    discussion,
    tabs,
    member,
    run,
    messages,
    viewKey,
    activities,
    draft,
    images,
    links,
    usesCustomProvider,
    modelConnection: source,
    disconnectedAccount:
      provider &&
      isNativeAccountProvider(provider) &&
      !(source ?? (!usesCustomProvider ? snapshot?.connection : undefined))?.authenticated
        ? providerLabel(provider)
        : undefined,
    imageGuidance,
  }
}
export type WorkspaceViewData = ReturnType<typeof useWorkspaceView>
