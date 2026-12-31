import { useMemo } from 'react'

import type { WorkspaceSnapshot } from '../../shared/contracts'

import { agentMessages, agentTabs, conversationKey, selectedDiscussion } from '../../shared/tabs'

import { effectiveModel, effectiveProvider } from '../../shared/agent-settings'
import { providerLabel, providerRuntime } from '../../shared/provider-runtime'
import { isNativeAccountProvider } from '../../shared/model-provider'
import { isPersonal } from '../../shared/personal'

import { runtimeImageGuidance, resolveProvider } from '../providers/provider-settings'
import { catalogModel, providerModelConnection } from '../../shared/model-connections'

import type { Project } from '../../shared/contracts'
import type { WorkspaceView } from '../../shared/tabs'
export function useWorkspaceView(
  snapshot: WorkspaceSnapshot | null,
  project: Project | undefined,
  ui: WorkspaceView,
  detail?: { discussionId: string; memberId: string },
) {
  const projectDiscussions =
    snapshot?.discussions.filter((item) => item.projectId === project?.id) ?? []
  const selection = project ? ui.projects[project.id] : undefined
  const discussion = project
    ? selectedDiscussion(project, projectDiscussions, selection)
    : undefined
  const tabs = agentTabs(project?.team, selection?.memberId)
  const member = project?.team.members.find((item) => item.id === tabs.activeId)
  const run = snapshot?.agentRuns?.find(
    (item) => item.projectId === project?.id && item.memberId === member?.id,
  )
  const detailId =
    detail &&
    detail.discussionId === discussion?.id &&
    project?.team.members.some((m) => m.id === detail.memberId)
      ? detail.memberId
      : undefined
  const internal = useMemo(
    () =>
      new Set(
        snapshot?.executions
          .filter((e) => e.discussionId === discussion?.id && e.phase !== 'discussion')
          .map((e) => e.id),
      ),
    [snapshot?.executions, discussion?.id],
  )
  const messages = useMemo(() => {
    if (!discussion) return []
    if (detailId) return agentMessages(discussion, detailId)
    if (project && isPersonal(project)) return discussion.messages
    return discussion.messages.filter(
      (m) =>
        !(m.runId && internal.has(m.runId)) &&
        m.inputSource !== 'coordinator' &&
        !(m.role === 'user' && m.memberId),
    )
  }, [discussion, internal, detailId, project])
  const viewKey =
    project && discussion
      ? conversationKey(project.id, discussion.id, project.team.coordinatorId)
      : ''
  const activities = useMemo(
    () =>
      snapshot?.activities.filter(
        (item) =>
          item.projectId === project?.id &&
          item.discussionId === discussion?.id &&
          (detailId ? item.memberId === detailId : !item.runId || !internal.has(item.runId)),
      ) ?? [],
    [snapshot?.activities, project?.id, discussion?.id, detailId, internal],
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
    detailId,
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
