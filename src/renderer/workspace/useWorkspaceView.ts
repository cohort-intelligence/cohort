import { useMemo } from 'react'

import type { WorkspaceSnapshot } from '../../shared/contracts'
import { callExecution } from '../conversation/agent-calls'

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
  detail?: { discussionId: string; memberId: string; callId?: string },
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
  const call =
    detailId && detail?.callId
      ? snapshot?.activities.find(
          (a) =>
            a.id === detail.callId &&
            a.discussionId === discussion?.id &&
            a.projectId === project?.id,
        )
      : undefined
  const execution =
    call && detailId ? callExecution(call, detailId, snapshot?.executions ?? []) : undefined
  const internal = useMemo(
    () =>
      new Map(
        snapshot?.executions
          .filter(
            (e) =>
              e.projectId === project?.id &&
              e.discussionId === discussion?.id &&
              e.phase !== 'discussion',
          )
          .map((e) => [e.id, e]),
      ),
    [snapshot?.executions, project?.id, discussion?.id],
  )
  const messages = useMemo(() => {
    if (!discussion) return []
    if (detailId) {
      const history = agentMessages(discussion, detailId)
      if (!detail?.callId) return history
      if (!execution) return []
      const ids = new Set(execution.messageIds)
      return history.filter(
        (m) => m.runId === execution.id || m.id === execution.inputMessageId || ids.has(m.id),
      )
    }
    if (project && isPersonal(project)) return discussion.messages
    return discussion.messages.filter((m) => {
      const run = m.runId ? internal.get(m.runId) : undefined
      if (!run) return m.inputSource !== 'coordinator' && !(m.role === 'user' && m.memberId)
      // Only automatic failure recovery addresses the user; nested advice belongs to its caller.
      return (
        run.phase === 'recovery' &&
        run.parentRunId === null &&
        run.memberId === project?.team.coordinatorId &&
        m.role === 'assistant' &&
        (!m.kind || m.kind === 'text')
      )
    })
  }, [discussion, internal, detailId, project, execution, detail?.callId])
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
          (detailId
            ? item.memberId === detailId &&
              (!detail?.callId || Boolean(execution && item.runId === execution.id))
            : !item.runId || !internal.has(item.runId)),
      ) ?? [],
    [
      snapshot?.activities,
      project?.id,
      discussion?.id,
      detailId,
      internal,
      detail?.callId,
      execution,
    ],
  )
  const displayed = useMemo(
    () =>
      new Set([
        ...messages.map((m) => `message:${m.id}`),
        ...activities.map((a) => `activity:${a.id}`),
      ]),
    [messages, activities],
  )
  const lastReply = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!
      if (
        message.role === 'assistant' &&
        message.status === 'complete' &&
        (!message.kind || message.kind === 'text') &&
        message.content.trim()
      )
        return message
    }
  }, [messages])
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
    displayed,
    lastReply,
    detailId,
    scopedCall: Boolean(detailId && detail?.callId),
    scrollKey:
      detailId && project && discussion
        ? conversationKey(project.id, discussion.id, JSON.stringify([detailId, detail?.callId]))
        : viewKey,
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
