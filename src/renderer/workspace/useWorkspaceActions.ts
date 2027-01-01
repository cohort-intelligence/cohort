import { useRef, useState } from 'react'

import type {
  AgentRun,
  Approval,
  Discussion,
  Message,
  TeamDefinition,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { userInputId } from '../../shared/conversation-timeline'
import {
  DISCUSSION_LIMITS,
  INPUT_SOURCE,
  MESSAGE_ROLE,
  MESSAGE_STATUS,
} from '../../shared/conversation-values'

import type { ToolGrantScope } from '../../shared/tool-settings'

import { modalCommand, renameDiscussionModal, type WorkspaceModal as Modal } from './modal-commands'
import { resolveApprovalAnswer, type ApprovalDraft } from './approval-queue'

import { useWorkspaceNavigation } from './useWorkspaceNavigation'
import { useWorkspaceSession } from './useWorkspaceSession'

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Project } from '../../shared/contracts'
import type { WorkspaceViewData } from './useWorkspaceView'
import { isPersonal, PERSONAL_SPACE_ID, workspaceContexts } from '../../shared/personal'

async function runGuarded<T>(
  lock: RefObject<boolean>,
  fallback: T,
  work: () => Promise<T>,
  onBusyChange?: (busy: boolean) => void,
): Promise<T> {
  if (lock.current) return fallback
  lock.current = true
  onBusyChange?.(true)
  try {
    return await work()
  } finally {
    lock.current = false
    onBusyChange?.(false)
  }
}

async function runKeyedGuard<K, T>(
  locks: RefObject<Set<K>>,
  key: K,
  onBusy: () => T,
  work: () => Promise<T>,
): Promise<T> {
  if (locks.current.has(key)) return onBusy()
  locks.current.add(key)
  try {
    return await work()
  } finally {
    locks.current.delete(key)
  }
}

interface WorkspaceActionsProps {
  project?: Project
  view: WorkspaceViewData
  session: Pick<
    ReturnType<typeof useWorkspaceSession>,
    'snapshotRef' | 'command' | 'report' | 'operate' | 'updateSnapshot'
  >
  navigation: Pick<
    ReturnType<typeof useWorkspaceNavigation>,
    | 'selectAgent'
    | 'selectDiscussion'
    | 'clearDiscussionSelection'
    | 'clearDiscussionData'
    | 'clearSentDraft'
    | 'clearSentImages'
    | 'clearSentLinks'
  >
  modal: Modal | null
  setModal: Dispatch<SetStateAction<Modal | null>>
  pending: boolean
  setPending: Dispatch<SetStateAction<boolean>>
  workspacePickerOpen: boolean
  settingsBusy: boolean
  closeSettings(): void
  focusDiscussion: RefObject<string | null>
}
export function useWorkspaceActions({
  project,
  view,
  session,
  navigation,
  modal,
  setModal,
  pending,
  setPending,
  workspacePickerOpen,
  settingsBusy,
  closeSettings,
  focusDiscussion,
}: WorkspaceActionsProps) {
  const {
    projectDiscussions,
    discussion,
    member,
    run,
    viewKey,
    draft,
    images,
    links,
    imageGuidance,
  } = view
  const { snapshotRef, command, report, operate, updateSnapshot } = session
  const {
    selectDiscussion,
    clearDiscussionSelection,
    clearSentDraft,
    clearSentImages,
    clearSentLinks,
  } = navigation
  const [answers, setAnswers] = useState<Record<string, ApprovalDraft>>({})
  const [quotes, setQuotes] = useState<Record<string, { messageId: string; recipientId: string }>>(
    {},
  )
  const quote = quotes[viewKey]
  const quotedMessage =
    quote && quote.recipientId === member?.id
      ? discussion?.messages.find((m) => m.id === quote.messageId)
      : undefined
  const changeQuote = (message?: Message, recipientId = member?.id) =>
    setQuotes((previous) => {
      const next = { ...previous }
      if (message && recipientId) next[viewKey] = { messageId: message.id, recipientId }
      else delete next[viewKey]
      return next
    })
  const [submission, setSubmission] = useState<{ viewKey: string; message: Message }>()
  const submittedHere = submission?.viewKey === viewKey ? submission.message : undefined
  // The committed message can arrive in a broadcast before the command resolves.
  const pendingMessage =
    submittedHere && !discussion?.messages.some((item) => userInputId(item) === submittedHere.id)
      ? submittedHere
      : undefined
  const creatingDiscussion = useRef(false)
  const sending = useRef(false)
  const submittingModal = useRef(false)
  const savingTeams = useRef(new Set<string>())
  const openingProject = useRef(false)
  const runPending = <T>(
    lock: RefObject<boolean>,
    fallback: T,
    work: () => Promise<T>,
  ): Promise<T> =>
    pending ? Promise.resolve(fallback) : runGuarded(lock, fallback, work, setPending)
  const saveTeam = (
    projectId: string,
    team: TeamDefinition,
    acknowledgePluginRisk: boolean,
  ): Promise<boolean> =>
    runKeyedGuard(
      savingTeams,
      projectId,
      () => {
        report(
          'Agent Team configuration is already being saved. Wait for it to finish, then try again.',
        )
        return false
      },
      () => command({ type: COMMAND.saveTeam, projectId, team, acknowledgePluginRisk }),
    )
  const createDiscussion = async (focus = true, title?: string): Promise<void> => {
    if (
      !project ||
      pending ||
      creatingDiscussion.current ||
      modal ||
      workspacePickerOpen ||
      settingsBusy
    )
      return
    const trimmedTitle = title?.trim() || undefined
    const empty = isPersonal(project)
      ? projectDiscussions.find((item) => !item.archived && !item.messages.length)
      : undefined
    if (empty) {
      selectDiscussion(empty.id)
      return
    }
    if (projectDiscussions.filter((item) => !item.archived).length >= DISCUSSION_LIMITS.active) {
      report('At most 200 discussions can be active in a project. Archive a discussion first.')
      return
    }
    const projectId = project.id
    const before = new Set(snapshotRef.current?.discussions.map((item) => item.id))
    await runPending(creatingDiscussion, undefined, async () => {
      if (
        await command({
          type: COMMAND.createDiscussion,
          projectId,
          ...(!isPersonal(project) && trimmedTitle ? { title: trimmedTitle } : {}),
        })
      ) {
        const next = snapshotRef.current
        const created =
          next?.discussions.find(
            (item) => item.projectId === projectId && !item.archived && !before.has(item.id),
          ) ??
          (isPersonal(project)
            ? next?.discussions.find(
                (item) => item.projectId === projectId && !item.archived && !item.messages.length,
              )
            : undefined)
        if (
          created &&
          (next?.activeProjectId === projectId ||
            (isPersonal(project) && next?.activeProjectId === null))
        ) {
          if (focus && !isPersonal(project)) focusDiscussion.current = created.id
          selectDiscussion(created.id)
        }
      }
    })
  }
  const startInstant = async (): Promise<boolean> => {
    if (!snapshotRef.current?.personal || modal || workspacePickerOpen || settingsBusy) return false
    return runPending(creatingDiscussion, false, async () => {
      const before = new Set(snapshotRef.current?.discussions.map((item) => item.id))
      const previous = isPersonal(project) ? discussion?.id : undefined
      clearDiscussionSelection(PERSONAL_SPACE_ID)
      if (!(await command({ type: COMMAND.startInstant }))) {
        if (previous) selectDiscussion(previous)
        return false
      }
      const next = snapshotRef.current
      const created = next?.discussions.find(
        (item) => item.projectId === PERSONAL_SPACE_ID && !before.has(item.id),
      )
      if (!created) {
        report('The new Instant chat is unavailable. Try again.')
        return false
      }
      if (next?.activeProjectId !== null) return false
      selectDiscussion(created.id)
      closeSettings()
      return true
    })
  }
  const send = async (override?: {
    content?: string
    skill?: { id: string; name: string }
  }): Promise<void> => {
    const bodyText = override?.content ?? draft
    if (
      !discussion ||
      !member ||
      (!bodyText.trim() && !override?.skill && !images.length && !links.length) ||
      (run &&
        !(
          run.owner === 'user' &&
          run.phase === 'discussion' &&
          run.discussionId === discussion.id
        )) ||
      imageGuidance
    )
      return
    await runPending(sending, undefined, async () => {
      const id = discussion.id
      const originalDraft = draft
      const author =
        project?.team.members.find((m) => m.id === quotedMessage?.memberId)?.name ?? 'Agent'
      const reference = quotedMessage
        ? `Quoted reply from ${author} (context only):\n${quotedMessage.content.replace(/^/gm, '> ')}`
        : ''
      const content = [reference, bodyText.trim(), ...links.map((link) => `<${link}>`)]
        .filter(Boolean)
        .join('\n\n')
      if (reference && content.length > DISCUSSION_LIMITS.content) {
        report(
          'The quoted reply and message exceed the message limit. Remove the quote or shorten the draft.',
        )
        return
      }
      const submissionId = crypto.randomUUID()
      setSubmission({
        viewKey,
        message: {
          id: submissionId,
          role: MESSAGE_ROLE.user,
          memberId: null,
          recipientId: member.id,
          inputSource: INPUT_SOURCE.user,
          ...(override?.skill ? { skillInvocation: override.skill } : {}),
          content,
          attachments: images,
          createdAt: Date.now(),
          status: MESSAGE_STATUS.complete,
        },
      })
      try {
        const accepted = await command({
          type: COMMAND.send,
          discussionId: id,
          memberId: member.id,
          submissionId,
          content,
          ...(images.length ? { attachmentIds: images.map((image) => image.id) } : {}),
          ...(override?.skill ? { skillId: override.skill.id } : {}),
        })
        if (
          accepted ||
          snapshotRef.current?.discussions
            .find((item) => item.id === id)
            ?.messages.some((item) => userInputId(item) === submissionId)
        ) {
          if (quote)
            setQuotes((previous) => {
              if (previous[viewKey] !== quote) return previous
              const next = { ...previous }
              delete next[viewKey]
              return next
            })
          clearSentDraft(viewKey, originalDraft)
          clearSentImages(viewKey, images)
          clearSentLinks(viewKey, links)
          if (project && !isPersonal(project) && member.id !== project.team.coordinatorId)
            navigation.selectAgent(project.team.coordinatorId, {
              discussionId: id,
              recipientId: member.id,
            })
        }
      } finally {
        setSubmission(undefined)
      }
    })
  }
  const submitModal = async (): Promise<void> => {
    if (!modal || !project) return
    await runPending(submittingModal, undefined, async () => {
      const nextCommand = modalCommand(modal, snapshotRef.current?.projects ?? [])
      if (!nextCommand) {
        report('This item is no longer available.')
        return
      }
      if (await command(nextCommand)) {
        if (modal.kind === 'delete-discussion')
          navigation.clearDiscussionData(modal.projectId, modal.discussionId)
        setModal(null)
      }
    })
  }
  const respond = async (
    approval: Approval,
    approved: boolean,
    scope?: ToolGrantScope,
  ): Promise<boolean> => {
    const succeeded = await command({
      type: COMMAND.respond,
      approvalId: approval.id,
      approved,
      answer: resolveApprovalAnswer(approval, answers[approval.id]),
      ...(scope ? { scope } : {}),
    })
    if (succeeded)
      setAnswers((current) => {
        const next = { ...current }
        delete next[approval.id]
        return next
      })
    return succeeded
  }
  const rename = (item: Discussion): void => {
    setModal(renameDiscussionModal(item))
  }
  const openProject = (): void => {
    if (settingsBusy) return
    void runPending(openingProject, undefined, () =>
      operate(async () => {
        updateSnapshot(await window.cohort.openProject())
        closeSettings()
      }),
    )
  }
  const openRecent = async (id: string): Promise<boolean> => {
    if (settingsBusy) return false
    return runPending(openingProject, false, async () => {
      const success = await command({ type: COMMAND.openRecentWorkspace, id })
      if (success) closeSettings()
      return success
    })
  }
  const openWorkContext = async (
    origin: Pick<AgentRun, 'projectId' | 'discussionId' | 'memberId' | 'runId'>,
  ): Promise<void> => {
    const current = snapshotRef.current
    const targetProject =
      current && workspaceContexts(current).find((item) => item.id === origin.projectId)
    const targetDiscussion = current?.discussions.find(
      (item) => item.id === origin.discussionId && item.projectId === origin.projectId,
    )
    if (!targetProject || !targetDiscussion) {
      report('The originating project or discussion is no longer available.')
      return
    }
    if (!targetProject.team.members.some((item) => item.id === origin.memberId)) {
      report('The originating Agent is no longer in this team.')
      return
    }
    if (
      (isPersonal(targetProject)
        ? current?.activeProjectId !== null
        : origin.projectId !== current?.activeProjectId) &&
      !(await command(
        isPersonal(targetProject)
          ? { type: COMMAND.selectPersonal }
          : { type: COMMAND.selectProject, projectId: origin.projectId },
      ))
    )
      return
    selectDiscussion(origin.discussionId, origin.memberId)
  }
  return {
    saveTeam,
    createDiscussion,
    startInstant,
    send,
    quotedMessage,
    changeQuote,
    pendingMessage,
    sendingHere: Boolean(submittedHere),
    submitModal,
    respond,
    rename,
    openProject,
    openRecent,
    openWorkContext,
    answers,
    setAnswers,
  }
}
