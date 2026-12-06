import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, FileText, FolderOpen, ImagePlus, Link2, Plus } from 'lucide-react'
import {
  errorMessage,
  type Discussion,
  type Project,
  type WorkspaceCommand,
} from '../../shared/contracts'
import {
  ATTACHMENT_LIMITS,
  LINK_URL_LIMIT,
  contextSelectionKey,
  linkAttachmentSchema,
  uniqueAttachments,
} from '../../shared/attachments'
import { COMMAND } from '../../shared/command-types'
import { DISCUSSION_STATUS } from '../../shared/conversation-values'
import { isPersonal } from '../../shared/personal'
import { filterContextFiles } from './context-filtering'
import { Popover } from '../components/Popover'

const attachmentPanels = {
  actions: { label: 'Add attachments', className: 'composer-attachment-menu' },
  context: { label: 'Choose Context files', className: 'context-file-list' },
  link: { label: 'Add link', className: 'composer-link-panel' },
}

export function ComposerAttachmentPicker({
  project,
  discussion,
  command,
  addImages,
  imagesDisabled,
  links,
  linksDisabled,
  addLink,
}: {
  project: Project
  discussion: Discussion
  command(command: WorkspaceCommand): Promise<boolean>
  addImages(): void
  imagesDisabled: boolean
  links: readonly string[]
  linksDisabled: boolean
  addLink(link: string): void
}) {
  const personal = isPersonal(project)
  const [view, setView] = useState<keyof typeof attachmentPanels>('actions')
  const [search, setSearch] = useState('')
  const [paths, setPaths] = useState(discussion.contextFiles)
  const [attachments, setAttachments] = useState(discussion.contextAttachments ?? [])
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const base = useRef({
    paths: discussion.contextFiles,
    attachmentIds: (discussion.contextAttachments ?? []).map((attachment) => attachment.id),
  })
  const signature = contextSelectionKey(
    discussion.contextFiles,
    (discussion.contextAttachments ?? []).map((attachment) => attachment.id),
  )
  const reset = (): void => {
    setPaths(discussion.contextFiles)
    setAttachments(discussion.contextAttachments ?? [])
    base.current = {
      paths: discussion.contextFiles,
      attachmentIds: (discussion.contextAttachments ?? []).map((attachment) => attachment.id),
    }
    setDirty(false)
    setError(null)
  }
  useEffect(() => {
    if (!dirty) reset()
  }, [signature, dirty])
  const idle = discussion.status === DISCUSSION_STATUS.idle
  const selected = paths.length + attachments.length
  const atLimit = selected >= ATTACHMENT_LIMITS.count
  const browse = async (): Promise<void> => {
    setPending(true)
    setError(null)
    try {
      const selection = await window.cohort.chooseFiles(discussion.id, 'context')
      if (!selection.paths.length && !selection.attachments.length) return
      const nextPaths = [...new Set([...paths, ...selection.paths])]
      const nextAttachments = uniqueAttachments([...attachments, ...selection.attachments])
      if (nextPaths.length + nextAttachments.length > ATTACHMENT_LIMITS.count)
        throw new Error(
          'Select at most 20 Context files. Remove a selected file before adding more.',
        )
      setPaths(nextPaths)
      setAttachments(nextAttachments)
      setDirty(true)
    } catch (failure) {
      console.error('Context selection failed:', failure)
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }
  const apply = async (control: HTMLButtonElement, close: () => void): Promise<void> => {
    if (!idle || pending) return
    setPending(true)
    const saved = await command({
      type: COMMAND.setContext,
      discussionId: discussion.id,
      paths,
      attachmentIds: attachments.map((attachment) => attachment.id),
      expectedContext: base.current,
    })
    setPending(false)
    if (saved) {
      setDirty(false)
      if (control.isConnected) close()
    } else
      setError(
        'Context could not be saved. Check the error details, or reset to the saved selection.',
      )
  }
  return (
    <div className="composer-attachment-picker">
      <Popover
        label={attachmentPanels[view].label}
        onClose={() => setView('actions')}
        trigger={<Plus size={16} aria-hidden="true" />}
        triggerProps={{
          className: 'composer-attachment-trigger',
          'aria-label': 'Add attachment',
          title: 'Add attachment',
        }}
        className={attachmentPanels[view].className}
      >
        {({ close, panel }) => {
          if (view === 'actions')
            return (
              <div className="composer-attachment-actions">
                <button
                  autoFocus
                  type="button"
                  onClick={() => {
                    setView('context')
                    if (!personal) void command({ type: COMMAND.refresh, projectId: project.id })
                  }}
                >
                  <FileText size={14} />
                  Context files
                </button>
                <button
                  type="button"
                  disabled={imagesDisabled}
                  onClick={() => {
                    close()
                    addImages()
                  }}
                >
                  <ImagePlus size={14} />
                  Images
                </button>
                <button type="button" disabled={linksDisabled} onClick={() => setView('link')}>
                  <Link2 size={14} />
                  Link
                </button>
              </div>
            )
          const heading = (
            <div className="composer-attachment-heading">
              <button
                type="button"
                className="composer-attachment-back"
                aria-label="Back to attachments"
                title="Back to attachments"
                onClick={() => setView('actions')}
              >
                <ArrowLeft size={14} aria-hidden="true" />
              </button>
              <strong>{view === 'context' ? 'Context files' : 'Add link'}</strong>
            </div>
          )
          if (view === 'link')
            return (
              <>
                {heading}
                <LinkAttachmentForm
                  links={links}
                  disabled={linksDisabled}
                  add={(link) => {
                    close()
                    addLink(link)
                  }}
                />
              </>
            )
          const files = filterContextFiles(
            [
              ...project.files,
              ...paths
                .filter((path) => !project.files.some((file) => file.path === path))
                .map((path) => ({ path, size: 0 })),
            ],
            search,
          )
          return (
            <>
              {heading}
              {!personal && (
                <input
                  autoFocus
                  type="search"
                  className="context-search"
                  aria-label="Search context files"
                  placeholder="Search by file name or path"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      panel.current
                        ?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')
                        ?.focus()
                    }
                  }}
                />
              )}
              <button
                autoFocus={personal}
                className="context-browse"
                disabled={!idle || pending}
                onClick={() => void browse()}
              >
                <FolderOpen size={14} />
                Choose files from computer…
              </button>
              <p className="context-results muted" role="status">
                {!personal && (
                  <>
                    {files.length} {files.length === 1 ? 'file' : 'files'}{' '}
                    {search.trim() ? 'matching' : 'available'} ·{' '}
                  </>
                )}
                {selected}/{ATTACHMENT_LIMITS.count} selected
              </p>
              {!idle ? (
                <p className="muted">Stop active discussion work before changing context.</p>
              ) : atLimit ? (
                <p className="muted">
                  Context limit reached. Remove a selected file to add another.
                </p>
              ) : null}
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="context-results-list">
                {attachments.map((attachment) => (
                  <label className="checkbox" key={attachment.id}>
                    <input
                      type="checkbox"
                      checked
                      disabled={!idle || pending}
                      onChange={() => {
                        setAttachments((current) =>
                          current.filter((item) => item.id !== attachment.id),
                        )
                        setDirty(true)
                      }}
                    />
                    <span>
                      {attachment.name}
                      <small>External reference</small>
                    </span>
                  </label>
                ))}
                {personal && !attachments.length && (
                  <p className="muted">
                    Choose text files from your computer. Only the files you select are shared with
                    this chat.
                  </p>
                )}
                {!personal && !files.length && (
                  <p className="muted">
                    {search.trim()
                      ? 'No files match this path search.'
                      : 'No source files are available.'}
                  </p>
                )}
                {!personal &&
                  files.map((file) => (
                    <label className="checkbox" key={file.path}>
                      <input
                        type="checkbox"
                        aria-label={file.path}
                        checked={paths.includes(file.path)}
                        disabled={!idle || pending || (!paths.includes(file.path) && atLimit)}
                        onChange={(event) => {
                          setPaths(
                            event.target.checked
                              ? [...paths, file.path]
                              : paths.filter((path) => path !== file.path),
                          )
                          setDirty(true)
                        }}
                      />
                      <span>
                        <strong>{file.path.split('/').at(-1)}</strong>
                        <small>{file.path}</small>
                      </span>
                    </label>
                  ))}
              </div>
              <div className="context-picker-actions">
                <button disabled={pending} onClick={reset}>
                  Reset to saved
                </button>
                <button
                  className="primary"
                  disabled={!idle || pending || !dirty}
                  onClick={(event) => void apply(event.currentTarget, close)}
                >
                  Apply selection
                </button>
              </div>
            </>
          )
        }}
      </Popover>
    </div>
  )
}

function LinkAttachmentForm({
  links,
  disabled,
  add,
}: {
  links: readonly string[]
  disabled: boolean
  add(link: string): void
}) {
  const inputId = useId()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className="composer-link-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled) return
        const parsed = linkAttachmentSchema.safeParse(value)
        if (!parsed.success) setError('Enter a valid HTTPS URL without embedded credentials.')
        else if (links.includes(parsed.data)) setError('This link is already attached.')
        else if (links.length >= ATTACHMENT_LIMITS.count)
          setError(`Attach at most ${ATTACHMENT_LIMITS.count} links to one message.`)
        else add(parsed.data)
      }}
    >
      <label htmlFor={inputId}>HTTPS URL</label>
      <div className="composer-link-form-row">
        <input
          id={inputId}
          autoFocus
          type="url"
          placeholder="https://example.com"
          maxLength={LINK_URL_LIMIT}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : undefined}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
        />
        <button type="submit" className="primary" disabled={disabled || !value.trim()}>
          Add link
        </button>
      </div>
      {error && (
        <p id={`${inputId}-error`} className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
