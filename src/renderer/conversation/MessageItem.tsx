import { memo, useLayoutEffect, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { linkAttachmentSchema } from '../../shared/attachments'
import type { Message } from '../../shared/contracts'
import { MESSAGE_KIND, MESSAGE_STATUS } from '../../shared/conversation-values'
import { AttachmentList } from './AttachmentList'
import { MarkdownCodePre, MarkdownStreamingContext } from './CodeBlock'
import { ConversationImage, localImageReference } from './ConversationImage'
import { TimelineTime, useTimelineTimestamp } from './TimelineTime'

function markdownUrl(href: string): string {
  return localImageReference(href) ? href : defaultUrlTransform(href)
}

interface Props {
  discussionId: string
  message: Message
  sending?: boolean
  author: string
  profile?(id: string): void
  reply?(id: string, message?: Message): void
  recipient?: string
  avatar: string
  hideMeta?: boolean
  continuation?: boolean
  agentToAgent?: boolean
  preview?: string
  openExternal(href: string): void
}

export const MessageItem = memo(function MessageItem({
  discussionId,
  message,
  sending = false,
  author,
  profile,
  reply,
  recipient,
  avatar,
  hideMeta = false,
  continuation = false,
  agentToAgent = false,
  preview,
  openExternal,
}: Props) {
  const reasoning = message.kind === MESSAGE_KIND.reasoning
  const compaction = message.kind === MESSAGE_KIND.compaction
  const streaming = message.status === MESSAGE_STATUS.streaming
  const {
    ref: detailsRef,
    visible: showDetailsTime,
    onContextMenu: onDetailsContextMenu,
  } = useTimelineTimestamp<HTMLDetailsElement>()
  const {
    ref: articleRef,
    visible: showArticleTime,
    onContextMenu: onArticleContextMenu,
  } = useTimelineTimestamp<HTMLElement>()
  const markdownComponents = useMemo<Components>(
    () => ({
      a: ({ href, children, node }) => {
        if (
          !href ||
          node?.children.some(
            (child) =>
              child.type === 'element' &&
              child.tagName === 'img' &&
              typeof child.properties.src === 'string' &&
              localImageReference(child.properties.src),
          )
        )
          return <>{children}</>
        const link = (
          <button
            type="button"
            className="text-link message-external-link"
            onClick={() => openExternal(href)}
          >
            {children}
          </button>
        )
        const reference = localImageReference(href)
        return reference ? (
          <ConversationImage
            reference={reference}
            label={typeof children === 'string' && children !== href ? children : undefined}
            fallback={link}
          />
        ) : (
          link
        )
      },
      img: ({ src, alt, title }) => {
        const reference = src && localImageReference(src)
        if (reference) return <ConversationImage reference={reference} label={alt} fallback={alt} />
        const url = linkAttachmentSchema.safeParse(src)
        return url.success ? (
          <img src={url.data} alt={alt} title={title} loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <>{alt}</>
        )
      },
      p: ({ children }) => {
        const reference =
          typeof children === 'string' && !/\s/.test(children) && localImageReference(children)
        return (
          <p>
            {reference ? <ConversationImage reference={reference} fallback={children} /> : children}
          </p>
        )
      },
      pre: MarkdownCodePre,
    }),
    [openExternal],
  )

  // Apply the phase default once; native toggles remain independent of stream updates.
  useLayoutEffect(() => {
    const details = detailsRef.current
    if ((!reasoning && !compaction) || !details) return
    const open = streaming && !agentToAgent
    if (open === details.open) return
    if (!open && details.contains(details.ownerDocument.activeElement)) {
      details.querySelector('summary')?.focus({ preventScroll: true })
    }
    details.open = open
  }, [agentToAgent, compaction, detailsRef, reasoning, streaming])

  const status = sending
    ? 'Sending…'
    : message.queued
      ? 'Queued'
      : message.status === MESSAGE_STATUS.complete
        ? ''
        : message.status
  const content = (
    <div className="markdown">
      <MarkdownStreamingContext.Provider value={streaming}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={markdownComponents}
          urlTransform={markdownUrl}
        >
          {message.content ||
            (streaming
              ? compaction
                ? 'Summarizing earlier turns...'
                : 'Thinking...'
              : reasoning
                ? '(No reasoning content.)'
                : compaction
                  ? '(No compaction summary.)'
                  : '(No response content.)')}
        </ReactMarkdown>
      </MarkdownStreamingContext.Provider>
    </div>
  )
  if (compaction)
    return (
      <details
        ref={detailsRef}
        className="timeline-detail compaction"
        data-timeline-id={message.id}
        aria-label="Compacted conversation"
        onContextMenu={onDetailsContextMenu}
      >
        <summary>
          <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
          <strong>{streaming ? 'Compacting conversation' : 'Compacted conversation'}</strong>
          {status && <span className={`badge ${message.status}`}>{status}</span>}
          {showDetailsTime && <TimelineTime createdAt={message.createdAt} />}
        </summary>
        {content}
      </details>
    )
  if (reasoning)
    return (
      <details
        ref={detailsRef}
        className="timeline-detail reasoning"
        data-timeline-id={message.id}
        aria-label="Reasoning process"
        onContextMenu={onDetailsContextMenu}
      >
        <summary>
          <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
          <strong>Reasoning / {author}</strong>
          {status && <span className={`badge ${message.status}`}>{status}</span>}
          {showDetailsTime && <TimelineTime createdAt={message.createdAt} />}
        </summary>
        {content}
      </details>
    )
  if (agentToAgent)
    return (
      <details
        ref={detailsRef}
        className={`message timeline-detail agent-message ${message.role}`}
        data-timeline-id={message.id}
        onContextMenu={onDetailsContextMenu}
      >
        <summary>
          <span className="agent-message-header">
            <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
            <strong>{author}</strong>
            {status && <span className={`badge ${message.status}`}>{status}</span>}
            {showDetailsTime && <TimelineTime createdAt={message.createdAt} />}
          </span>
          {preview && <span className="agent-message-preview">{preview}</span>}
        </summary>
        <div className="agent-message-body">
          {(message.content || !message.attachments?.length) && content}
          <AttachmentList discussionId={discussionId} attachments={message.attachments ?? []} />
        </div>
      </details>
    )
  const showAuthor = !continuation && !hideMeta
  return (
    <article
      ref={articleRef}
      className={`message ${message.role}${continuation ? ' message-continuation' : ''}`}
      data-timeline-id={message.id}
      data-sending={sending || undefined}
      aria-label={continuation || hideMeta ? author : undefined}
      onContextMenu={onArticleContextMenu}
    >
      {continuation &&
        profile &&
        reply &&
        message.memberId &&
        !streaming &&
        message.content.trim() && (
          <button
            type="button"
            className="text-link member-reply"
            aria-label={`Reply to ${author}`}
            onClick={() => reply(message.memberId!, message)}
          >
            Reply
          </button>
        )}
      {(showAuthor || status || showArticleTime) && (
        <div className="message-meta">
          {showAuthor &&
            (profile && message.memberId ? (
              <>
                <button
                  type="button"
                  className="member-byline"
                  aria-label={`View ${author} profile`}
                  onClick={() => profile(message.memberId!)}
                >
                  <span className={`avatar ${message.role}`}>{avatar}</span>
                  <strong>{author}</strong>
                </button>
                {reply && !streaming && message.content.trim() && (
                  <button
                    type="button"
                    className="text-link member-reply"
                    aria-label={`Reply to ${author}`}
                    onClick={() => reply(message.memberId!, message)}
                  >
                    Reply
                  </button>
                )}
              </>
            ) : (
              <>
                <span className={`avatar ${message.role}`}>{avatar}</span>
                <strong>{author}</strong>
              </>
            ))}
          {status && <span className="message-status">{status}</span>}
          {showArticleTime && <TimelineTime createdAt={message.createdAt} />}
        </div>
      )}
      {recipient && <span className="message-skill-pill">@{recipient}</span>}
      {message.skillInvocation && (
        <div className="message-skill-pill" aria-label={`Skill ${message.skillInvocation.name}`}>
          <span>/{message.skillInvocation.name}</span>
        </div>
      )}
      {(message.content || (!message.attachments?.length && !message.skillInvocation)) && content}
      <AttachmentList discussionId={discussionId} attachments={message.attachments ?? []} />
    </article>
  )
})
