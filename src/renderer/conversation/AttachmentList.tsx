import { useEffect, useRef, useState } from 'react'
import { FileText, X } from 'lucide-react'
import { errorMessage } from '../../shared/contracts'
import type { Attachment } from '../../shared/attachments'

function AttachmentItem({
  discussionId,
  attachment,
  remove,
}: {
  discussionId: string
  attachment: Attachment
  remove?: () => void
}) {
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const preview = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let current = true
    void window.cohort
      .readAttachment(discussionId, attachment.id)
      .then((result) => {
        if (current) setContent(result.content)
      })
      .catch((failure: unknown) => {
        console.error('Attachment preview failed:', failure)
        if (current) setError(errorMessage(failure))
      })
    return () => {
      current = false
    }
  }, [discussionId, attachment.id])
  return (
    <div className={`attachment-item ${attachment.kind}`}>
      <button
        className="attachment-open"
        aria-label={`Preview ${attachment.name}`}
        disabled={!content || Boolean(error)}
        onClick={() => preview.current?.showModal()}
      >
        {attachment.kind === 'image' && content ? (
          <img
            src={content}
            alt={attachment.name}
            onError={() => {
              console.error(`Image preview could not decode ${attachment.name}.`)
              setError(`Cannot decode ${attachment.name}. Remove it and choose a valid image.`)
            }}
          />
        ) : (
          <FileText size={20} />
        )}
        <span>{attachment.name}</span>
      </button>
      {remove && (
        <button
          className="attachment-remove icon-button"
          aria-label={`Remove attachment ${attachment.name}`}
          onClick={remove}
        >
          <X size={13} />
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <dialog
        className="attachment-preview"
        ref={preview}
        aria-label={`Preview ${attachment.name}`}
        closedby="any"
      >
        <div className="section-heading">
          <strong>{attachment.name}</strong>
          <button
            className="icon-button"
            aria-label="Close attachment preview"
            onClick={() => preview.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        {attachment.kind === 'image' ? (
          <img src={content ?? undefined} alt={attachment.name} />
        ) : (
          <pre>{content}</pre>
        )}
      </dialog>
    </div>
  )
}

export function AttachmentList({
  discussionId,
  attachments,
  remove,
}: {
  discussionId: string
  attachments: readonly Attachment[]
  remove?: (id: string) => void
}) {
  if (!attachments.length) return null
  return (
    <div className="attachment-list" aria-label="Attachments">
      {attachments.map((attachment) => (
        <AttachmentItem
          key={attachment.id}
          discussionId={discussionId}
          attachment={attachment}
          remove={remove ? () => remove(attachment.id) : undefined}
        />
      ))}
    </div>
  )
}
