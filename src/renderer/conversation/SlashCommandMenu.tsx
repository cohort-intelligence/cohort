import { useEffect, useRef } from 'react'
import { SLASH_COMMAND_GROUP, type SlashCommandItem } from '../../shared/slash-commands'
import type { SlashFeedback } from './useSlashCommands'
import './slash-commands.css'

interface Props {
  listId: string
  open: boolean
  query: string
  items: readonly SlashCommandItem[]
  activeIndex: number
  feedback: SlashFeedback | null
  canSendPlain: boolean
  selectItem(item: SlashCommandItem): void
  hoverIndex(index: number): void
  sendAsPlainText(): void
  dismissFeedback(): void
}

const GROUP_LABELS = {
  [SLASH_COMMAND_GROUP.commands]: 'Commands',
  [SLASH_COMMAND_GROUP.skills]: 'Skills',
} as const

export function SlashCommandMenu({
  listId,
  open,
  query,
  items,
  activeIndex,
  feedback,
  canSendPlain,
  selectItem,
  hoverIndex,
  sendAsPlainText,
  dismissFeedback,
}: Props) {
  const activeOptionRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (open) activeOptionRef.current?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const groups = ([SLASH_COMMAND_GROUP.commands, SLASH_COMMAND_GROUP.skills] as const)
    .map((group) => ({
      group,
      label: GROUP_LABELS[group],
      entries: items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.group === group),
    }))
    .filter((section) => section.entries.length > 0)

  return (
    <>
      {feedback && (
        <div
          className={`slash-feedback${feedback.kind === 'error' ? ' error' : ''}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.message}</span>
          <div className="slash-feedback-actions">
            {feedback.allowPlainSend && (
              <button
                type="button"
                className="slash-feedback-button"
                disabled={!canSendPlain}
                onClick={sendAsPlainText}
              >
                Send as message
              </button>
            )}
            <button type="button" className="text-link" onClick={dismissFeedback}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {open && (
        <div className="slash-menu">
          <div id={listId} className="slash-menu-list" role="listbox" aria-label="Slash commands">
            {groups.length ? (
              groups.map((section) => (
                <div
                  key={section.group}
                  className="slash-menu-group"
                  role="group"
                  aria-label={section.label}
                >
                  <div className="slash-menu-group-label" aria-hidden="true">
                    {section.label}
                  </div>
                  {section.entries.map(({ item, index }) => {
                    const selected = index === activeIndex
                    const optionId = `${listId}-option-${index}`
                    return (
                      <button
                        key={item.id}
                        id={optionId}
                        ref={selected ? activeOptionRef : null}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        className="slash-menu-item"
                        aria-selected={selected}
                        aria-disabled={item.disabled || undefined}
                        title={item.disabledReason ?? item.description}
                        onMouseDown={(event) => {
                          event.preventDefault()
                        }}
                        onMouseEnter={() => hoverIndex(index)}
                        onClick={() => selectItem(item)}
                      >
                        <span className="slash-menu-item-main">
                          <span className="slash-menu-command">/{item.name}</span>
                          {item.argumentHint && (
                            <span className="slash-menu-args">{item.argumentHint}</span>
                          )}
                        </span>
                        <span className="slash-menu-meta">
                          <span className="slash-menu-description">
                            {item.disabledReason ?? item.description}
                          </span>
                          {item.skill && (
                            <span className="slash-menu-badge" aria-hidden="true">
                              Skill
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            ) : (
              <div className="slash-menu-empty" role="status">
                No matching slash command for “/{query}”. Press Enter to see options or Esc to
                dismiss.
              </div>
            )}
          </div>
          <div className="slash-menu-footer" aria-hidden="true">
            <span>↑↓ Navigate · Tab Complete · Enter Run · Esc Close</span>
          </div>
        </div>
      )}
    </>
  )
}
