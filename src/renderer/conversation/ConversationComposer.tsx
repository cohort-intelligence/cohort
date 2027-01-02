import { useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, ChevronDown, ChevronRight, FileDiff, Link2, Plug, Square, X } from 'lucide-react'
import { Popover } from '../components/Popover'
import type {
  AgentRun,
  Discussion,
  Project,
  TeamMember,
  Message,
  WorkspaceCommand,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { DISCUSSION_STATUS } from '../../shared/conversation-values'
import { AGENT_RUN_OWNER, AGENT_RUN_PHASE } from '../../shared/runtime-values'
import type { WorkbenchTarget } from '../workbench/navigation'
import { errorMessage } from '../../shared/contracts'
import { ATTACHMENT_LIMITS, uniqueAttachments, type Attachment } from '../../shared/attachments'
import { ComposerAttachmentPicker } from './ComposerAttachmentPicker'
import { AttachmentList } from './AttachmentList'
import { imageUploads } from './image-input'
import { SlashCommandMenu } from './SlashCommandMenu'
import { useSlashCommands, type SendOverride } from './useSlashCommands'
import { runPhaseLabel } from '../workspace/runtime-feedback'
import { isPersonal } from '../../shared/personal'
import { useRecipients } from './useRecipients'

interface Props {
  project: Project
  discussion: Discussion
  member: TeamMember | undefined
  run: AgentRun | undefined
  runs?: AgentRun[]
  selectRecipient?(id: string): void
  previousReply?: Message
  quote?: Message
  changeQuote?(message?: Message): void
  authenticated: boolean
  requiresCopilot?: boolean
  disconnectedAccount?: string
  draft: string
  pending: boolean
  sending: boolean
  composer: RefObject<HTMLTextAreaElement | null>
  changeDraft(content: string): void
  send(override?: SendOverride): Promise<void>
  createDiscussion?(focus?: boolean, title?: string): Promise<void>
  command(command: WorkspaceCommand): Promise<boolean>
  setEvidence(view: WorkbenchTarget): void
  images?: Attachment[]
  imageGuidance?: string | null
  changeImages?(update: (current: Attachment[]) => Attachment[]): void
  links: readonly string[]
  changeLinks(update: (current: readonly string[]) => string[]): void
  pluginPanel?: ReactNode
  agentSettings?: ReactNode
  permissionControl?: ReactNode
  connectProvider?(): void
}

function ConversationComposer({
  project,
  discussion,
  member,
  run,
  selectRecipient,
  previousReply,
  quote,
  changeQuote,
  runs = [],
  authenticated,
  requiresCopilot = true,
  disconnectedAccount,
  draft,
  pending,
  sending,
  composer,
  changeDraft,
  send,
  createDiscussion,
  command,
  setEvidence,
  images = [],
  imageGuidance,
  changeImages,
  links,
  changeLinks,
  pluginPanel,
  agentSettings,
  permissionControl,
  connectProvider,
}: Props) {
  const personal = isPersonal(project)
  const multiAgent = !personal && project.team.members.length > 1
  const canMention = multiAgent || (!personal && !member)
  const recipient = canMention && member?.id !== project.team.coordinatorId ? member : undefined
  const clearRecipient = () => {
    selectRecipient?.(project.team.coordinatorId)
    composer.current?.focus({ preventScroll: true })
  }
  const recipients = useRecipients(
    project,
    runs,
    composer,
    draft,
    changeDraft,
    canMention && !pending ? selectRecipient : undefined,
  )
  const formId = useId()
  const recipientId = `${formId}-recipient`
  const messageDescription = canMention
    ? `${recipientId} composer-send-guidance`
    : 'composer-send-guidance'
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const [importing, setImporting] = useState(false)
  const importingRef = useRef(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const addImages = async (files?: File[]): Promise<void> => {
    if (!changeImages) return
    if (importingRef.current || pending) {
      setImageError('Wait for the current action to finish, then add these images again.')
      return
    }
    importingRef.current = true
    setImporting(true)
    setImageError(null)
    try {
      const imported = files
        ? await window.cohort.importImages(discussion.id, await imageUploads(files))
        : (await window.cohort.chooseFiles(discussion.id, 'images')).attachments
      const combined = uniqueAttachments([...images, ...imported])
      if (combined.length > ATTACHMENT_LIMITS.count)
        throw new Error('Attach at most 20 images to one message.')
      changeImages((current) => uniqueAttachments([...current, ...imported]))
    } catch (failure) {
      console.error('Image attachment failed:', failure)
      setImageError(errorMessage(failure))
    } finally {
      importingRef.current = false
      setImporting(false)
    }
  }
  const canFollowUp =
    run?.owner === AGENT_RUN_OWNER.user &&
    run.phase === AGENT_RUN_PHASE.discussion &&
    run.discussionId === discussion.id
  const responses = (runs.length ? runs : run ? [run] : []).filter(
    (item) =>
      item.projectId === project.id &&
      item.discussionId === discussion.id &&
      item.owner === AGENT_RUN_OWNER.user &&
      item.phase === AGENT_RUN_PHASE.discussion,
  )
  const memberName = (id: string | null) =>
    project.team.members.find((m) => m.id === id)?.name ?? 'Agent'
  const directResponse = !multiAgent && responses.length === 1 ? responses[0] : undefined
  const stop = (id: string) =>
    void command({ type: COMMAND.stopDiscussion, discussionId: discussion.id, memberId: id })
  const hasContent = Boolean(draft.trim() || images.length || links.length)
  const ready = Boolean(
    member && hasContent && (!run || canFollowUp) && !pending && !importing && !imageGuidance,
  )
  const guideToAccount = ready && !run && !connectProvider && disconnectedAccount
  const canSend = ready && !guideToAccount && (authenticated || !requiresCopilot)
  const modelTrigger = () =>
    toolbarRef.current?.querySelector<HTMLButtonElement>('[data-slash-trigger="model"]')
  const slash = useSlashCommands({
    project,
    discussion,
    member,
    run,
    authenticated,
    requiresCopilot,
    pending,
    canFollowUp,
    draft,
    composer,
    changeDraft,
    send,
    createDiscussion,
    command,
    setEvidence,
    openModelSelector: () => {
      if (connectProvider) {
        connectProvider()
        return
      }
      modelTrigger()?.click()
    },
    openPermissionsSelector: () => {
      toolbarRef.current
        ?.querySelector<HTMLButtonElement>('[data-slash-trigger="permissions"]')
        ?.click()
    },
  })
  const showSetup = Boolean(guideToAccount && !slash.isSlashCommand)
  const canSubmit = canSend || showSetup || (slash.isSlashCommand && !importing)
  const sendGuidance = sending
    ? 'Wait for the current submission to finish.'
    : canFollowUp
      ? 'Send additional instructions to this discussion. They will be handled at the next conversation boundary.'
      : run
        ? `${member?.name ?? 'This Agent'} is busy with ${runPhaseLabel(run.phase).toLowerCase()} ${
            run.owner === AGENT_RUN_OWNER.coordinator
              ? 'for the coordinator'
              : 'from your conversation'
          }. Wait for it to finish before sending; your draft stays editable.`
        : pending
          ? 'Wait for the current action to finish before sending.'
          : !member
            ? 'Choose an Agent before sending.'
            : showSetup || (!authenticated && requiresCopilot)
              ? `Connect ${disconnectedAccount ?? (personal ? 'a model provider' : 'Copilot')} before sending. Your draft is kept.`
              : importing
                ? 'Preparing images. Your draft is kept.'
                : imageGuidance
                  ? imageGuidance
                  : !hasContent
                    ? 'Write a message to send. Enter sends; Shift+Enter adds a new line.'
                    : 'Enter sends; Shift+Enter adds a new line.'

  const isGitProject = !personal && Boolean(project.workspace?.repositoryPath)
  const changedFiles = project.changeSummary?.files ?? project.changes.length
  const showChangesPill = isGitProject && changedFiles > 0
  const changesAriaLabel = project.changeSummary
    ? `Review ${changedFiles} changed ${changedFiles === 1 ? 'file' : 'files'} in Git Diffs (+${project.changeSummary.additions}, -${project.changeSummary.deletions})`
    : `Review ${changedFiles} changed ${changedFiles === 1 ? 'file' : 'files'} in Git Diffs`

  return (
    <div className="composer-wrap">
      {pluginPanel}
      <SlashCommandMenu
        listId={slash.listId}
        open={slash.menuOpen}
        query={slash.query}
        items={slash.items}
        activeIndex={slash.activeIndex}
        feedback={slash.feedback}
        canSendPlain={canSend}
        selectItem={slash.selectItem}
        hoverIndex={slash.setActiveIndex}
        sendAsPlainText={slash.sendAsPlainText}
        dismissFeedback={slash.dismissFeedback}
      />
      {showChangesPill && (
        <div className="composer-changes-bar">
          <button
            type="button"
            className="composer-changes-pill"
            aria-label={changesAriaLabel}
            title="Open Git Diffs"
            onClick={() => setEvidence({ kind: 'changes' })}
          >
            <span className="composer-changes-lead">
              <FileDiff size={13} aria-hidden="true" />
              <span className="composer-changes-count">
                {changedFiles} {changedFiles === 1 ? 'file' : 'files'} changed
              </span>
            </span>
            <span className="composer-changes-meta">
              {project.changeSummary && (
                <span className="composer-changes-lines" aria-hidden="true">
                  <span className="composer-changes-added">+{project.changeSummary.additions}</span>
                  <span className="composer-changes-removed">
                    -{project.changeSummary.deletions}
                  </span>
                </span>
              )}
              <ChevronRight size={13} aria-hidden="true" />
            </span>
          </button>
        </div>
      )}
      <div
        className={`composer${dragging ? ' dragging-images' : ''}`}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDragging(false)
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDragging(false)
          void addImages(Array.from(event.dataTransfer.files))
        }}
      >
        {discussion.contextFiles.length > 0 && (
          <div className="context-chips">
            {discussion.contextFiles.map((path) => (
              <span className="context-chip" key={path}>
                <button
                  title={`Preview source file ${path}`}
                  onClick={() => setEvidence({ kind: 'files', path })}
                >
                  {path}
                </button>
                <button
                  aria-label={`Remove context ${path}`}
                  disabled={discussion.status !== DISCUSSION_STATUS.idle}
                  onClick={() =>
                    void command({
                      type: COMMAND.setContext,
                      discussionId: discussion.id,
                      paths: discussion.contextFiles.filter((item) => item !== path),
                      attachmentIds: (discussion.contextAttachments ?? []).map(
                        (attachment) => attachment.id,
                      ),
                    })
                  }
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <AttachmentList
          discussionId={discussion.id}
          attachments={discussion.contextAttachments ?? []}
          remove={
            discussion.status === DISCUSSION_STATUS.idle
              ? (id) =>
                  void command({
                    type: COMMAND.setContext,
                    discussionId: discussion.id,
                    paths: discussion.contextFiles,
                    attachmentIds: (discussion.contextAttachments ?? [])
                      .filter((attachment) => attachment.id !== id)
                      .map((attachment) => attachment.id),
                  })
              : undefined
          }
        />
        <AttachmentList
          discussionId={discussion.id}
          attachments={images}
          remove={
            pending
              ? undefined
              : (id) => changeImages?.((current) => current.filter((image) => image.id !== id))
          }
        />
        {links.length > 0 && (
          <div className="context-chips" role="group" aria-label="Attached links">
            {links.map((link) => (
              <span className="context-chip composer-link-chip" key={link}>
                <Link2 size={13} aria-hidden="true" />
                <span className="composer-link-label" title={link}>
                  {link}
                </span>
                <button
                  type="button"
                  aria-label={`Remove link ${link}`}
                  title="Remove link"
                  disabled={pending}
                  onClick={() => changeLinks((current) => current.filter((url) => url !== link))}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
        {imageError && (
          <p className="error" role="alert">
            {imageError}
          </p>
        )}
        {imageGuidance && (
          <p className="error" role="alert">
            {imageGuidance}
          </p>
        )}
        {importing && (
          <p className="muted" role="status">
            Preparing images…
          </p>
        )}
        {quote ? (
          <div className="discussion-notice reply-quote">
            <details>
              <summary className="truncate">
                Quoting {memberName(quote.memberId)}: {quote.content}
              </summary>
              <p>{quote.content}</p>
            </details>
            <button
              type="button"
              className="icon-button"
              aria-label="Remove quote"
              disabled={pending}
              onClick={() => changeQuote?.()}
            >
              <X size={14} />
            </button>
          </div>
        ) : (
          previousReply &&
          previousReply.memberId !== member?.id &&
          canMention && (
            <button
              type="button"
              className="text-link quote-last"
              disabled={pending}
              onClick={() => changeQuote?.(previousReply)}
            >
              Quote last reply from {memberName(previousReply.memberId)}
            </button>
          )
        )}
        <span id="composer-send-guidance" className="sr-only">
          {sendGuidance}
        </span>
        <form
          id={formId}
          className="composer-message"
          onSubmit={(event) => {
            event.preventDefault()
            if (slash.isSlashCommand) {
              void slash.handleSubmit()
              return
            }
            if (showSetup) {
              const trigger = modelTrigger()
              const panel = trigger?.popoverTargetElement
              if (!trigger || !(panel instanceof HTMLElement)) return
              if (panel.matches(':popover-open')) {
                panel
                  .querySelector<HTMLElement>('[data-popover-return="connect-provider"]')
                  ?.focus()
              } else {
                panel.dataset.restoreFocus = 'connect-provider'
                trigger.click()
              }
              return
            }
            if (canSend) {
              composer.current?.focus({ preventScroll: true })
              void send()
            }
          }}
        >
          {canMention && (
            <span id={recipientId} className="sr-only">
              {member ? `Send to ${member.name}` : 'Type @ to choose an Agent'}
            </span>
          )}
          {recipient && (
            <button
              type="button"
              className="composer-recipient"
              aria-label={`Remove @${recipient.name}`}
              title={`Remove @${recipient.name}`}
              disabled={pending || !selectRecipient}
              onClick={clearRecipient}
            >
              <span className="truncate">@{recipient.name}</span>
              <X size={12} aria-hidden="true" />
            </button>
          )}
          <label className="sr-only" htmlFor={`${formId}-message`}>
            Message
          </label>
          <textarea
            id={`${formId}-message`}
            ref={composer}
            aria-label="Message"
            aria-describedby={messageDescription}
            aria-expanded={slash.menuOpen || undefined}
            aria-controls={slash.menuOpen ? slash.listId : undefined}
            aria-activedescendant={slash.activeDescendantId}
            placeholder={
              canFollowUp
                ? personal
                  ? 'Add to this chat...'
                  : 'Add instructions for the team...'
                : run
                  ? `${member?.name ?? 'This Agent'} is busy. Your draft stays editable.`
                  : authenticated || !requiresCopilot || connectProvider
                    ? personal
                      ? 'Ask anything, or type / for commands...'
                      : canMention
                        ? 'Describe a task, @ an Agent, or type / for commands...'
                        : 'Describe a task, bug, or question, or type / for commands...'
                    : `Write a message, then connect ${personal ? 'a provider' : 'Copilot'} to send`
            }
            value={draft}
            disabled={pending && !sending}
            readOnly={sending}
            rows={2}
            {...recipients.aria}
            onBlur={recipients.close}
            onClick={recipients.close}
            onChange={(event) => {
              changeDraft(event.target.value)
              recipients.update(
                event.currentTarget,
                event.nativeEvent instanceof InputEvent &&
                  event.nativeEvent.inputType === 'insertFromPaste',
              )
            }}
            onPaste={(event) => {
              if (sending) return
              const files = Array.from(event.clipboardData.files).filter((file) =>
                file.type.startsWith('image/'),
              )
              if (files.length) {
                event.preventDefault()
                void addImages(files)
              }
            }}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                recipients.keyDown(event) ||
                slash.handleKeyDown(event)
              )
                return
              if (
                event.key === 'Backspace' &&
                recipient &&
                !pending &&
                event.currentTarget.selectionStart === 0 &&
                event.currentTarget.selectionEnd === 0
              ) {
                event.preventDefault()
                clearRecipient()
                return
              }
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) recipients.close()
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (canSubmit) event.currentTarget.form?.requestSubmit()
              }
            }}
          />
        </form>
        {recipients.menu}
        <div className="composer-toolbar">
          <div className="composer-options" ref={toolbarRef}>
            <ComposerAttachmentPicker
              key={`${discussion.id}:${project.workspace?.id ?? project.path}`}
              project={project}
              discussion={discussion}
              command={command}
              addImages={() => void addImages()}
              imagesDisabled={pending || importing}
              links={links}
              linksDisabled={pending}
              addLink={(link) => {
                changeLinks((current) => [...new Set([...current, link])])
                composer.current?.focus({ preventScroll: true })
              }}
            />
            {connectProvider ? (
              <button
                type="button"
                className="agent-settings-trigger agent-runtime-trigger"
                onClick={connectProvider}
              >
                <Plug size={14} aria-hidden="true" />
                <span className="agent-runtime-model-name">Connect provider</span>
              </button>
            ) : (
              (agentSettings ?? (
                <span className="model-label">
                  {member?.model ?? project.team.defaults.model ?? 'Copilot default'}
                </span>
              ))
            )}
            {permissionControl}
          </div>
          <div className="composer-actions" data-split={responses.length > 0 || undefined}>
            {directResponse ? (
              <button
                type="button"
                className="composer-stop"
                aria-label="Stop response"
                title="Stop response"
                onClick={() => stop(directResponse.memberId)}
              >
                <Square size={11} fill="currentColor" aria-hidden="true" />
              </button>
            ) : (
              responses.length > 0 && (
                <Popover
                  label="Stop a response"
                  className="stop-targets"
                  triggerProps={{
                    className: 'composer-stop',
                    'aria-label': `Choose response to stop (${responses.length})`,
                    title: 'Choose a response to stop',
                  }}
                  trigger={
                    <>
                      <Square size={11} fill="currentColor" aria-hidden="true" />
                      <ChevronDown size={12} aria-hidden="true" />
                    </>
                  }
                >
                  {({ close }) => (
                    <>
                      <span className="eyebrow">Stop a response</span>
                      {responses.map(({ memberId }) => (
                        <button
                          key={memberId}
                          type="button"
                          title={`Stop ${memberName(memberId)}`}
                          onClick={() => {
                            close()
                            stop(memberId)
                          }}
                        >
                          <Square size={10} fill="currentColor" aria-hidden="true" />
                          <span className="truncate">Stop {memberName(memberId)}</span>
                        </button>
                      ))}
                    </>
                  )}
                </Popover>
              )
            )}
            <button
              className="send-button"
              type="submit"
              form={formId}
              aria-label="Send message"
              aria-describedby={messageDescription}
              title={sendGuidance}
              disabled={!canSubmit}
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function renderConversationComposer(props: Props) {
  return (
    <ConversationComposer
      key={`${props.project.id}:${props.discussion.id}:${props.member?.id}`}
      {...props}
    />
  )
}
