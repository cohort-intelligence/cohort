import { useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ChevronDown } from 'lucide-react'
import type { AgentRun, Project, TeamMember } from '../../shared/contracts'

export function useRecipients(
  project: Project,
  member: TeamMember | undefined,
  runs: AgentRun[],
  composer: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  change: (text: string) => void,
  select?: (id: string) => void,
) {
  const id = useId()
  const [range, setRange] = useState<{ start: number; end: number } | null>(null)
  const [index, setIndex] = useState(0)
  const [search, setSearch] = useState('')
  const searchField = useRef<HTMLInputElement>(null)
  const typed = range && range.start >= 0
  const query = (typed ? draft.slice(range.start + 1, range.end) : search).toLowerCase()
  const rank = (m: TeamMember) => {
    const name = m.name.toLowerCase()
    return name.startsWith(query) ? 0 : name.includes(query) ? 1 : 2
  }
  const matches = project.team.members
    .filter((m) => rank(m) < 2 || m.prompt.toLowerCase().includes(query))
    .sort((a, b) => rank(a) - rank(b))
  const active = matches[index]
  const close = () => setRange(null)
  const choose = (target: TeamMember) => {
    const caret = typed ? range.start : (composer.current?.selectionStart ?? draft.length)
    if (typed) change(draft.slice(0, range.start) + draft.slice(range.end))
    close()
    select?.(target.id)
    requestAnimationFrame(() => {
      composer.current?.focus({ preventScroll: true })
      composer.current?.setSelectionRange(caret, caret)
    })
  }
  const keyDown = (event: KeyboardEvent) => {
    if (!range || event.nativeEvent.isComposing) return false
    if (event.key === 'Escape') {
      close()
      composer.current?.focus()
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (active) choose(active)
      else close()
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length) {
      const next = (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length
      setIndex(next)
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else return false
    event.preventDefault()
    return true
  }
  const aria = range
    ? {
        'aria-controls': id,
        'aria-expanded': true,
        'aria-activedescendant': active ? `${id}-${index}` : undefined,
      }
    : {}
  return {
    keyDown,
    aria: typed ? aria : {},
    close,
    update: (input: HTMLTextAreaElement, paste: boolean) => {
      const end = input.selectionStart
      const match = /(?:^|\s)@([^\s@]*)$/u.exec(input.value.slice(0, end))
      setRange(select && !paste && match ? { start: end - match[1]!.length - 1, end } : null)
      setIndex(0)
    },
    trigger: (
      <button
        type="button"
        className="recipient-trigger"
        disabled={!select}
        aria-haspopup="listbox"
        aria-label={`Send to ${member?.name ?? 'Agent'}`}
        aria-expanded={Boolean(range)}
        onClick={() => {
          if (range) {
            close()
            return
          }
          setSearch('')
          setIndex(0)
          setRange({ start: -1, end: -1 })
          requestAnimationFrame(() => searchField.current?.focus())
        }}
      >
        To: <strong>{member?.name ?? 'Choose an Agent'}</strong>
        <ChevronDown size={12} />
      </button>
    ),
    menu: range && (
      <div
        className="recipient-menu"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) close()
        }}
      >
        {!typed && (
          <input
            type="search"
            aria-label="Search team members"
            placeholder="Search by name or instructions"
            ref={searchField}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setIndex(0)
            }}
            onKeyDown={keyDown}
            {...aria}
          />
        )}
        <div role="listbox" id={id} aria-label="Message recipient">
          {matches.map((m, j) => {
            const busy = runs.some((r) => r.projectId === project.id && r.memberId === m.id)
            return (
              <button
                tabIndex={-1}
                key={m.id}
                type="button"
                id={`${id}-${j}`}
                role="option"
                aria-selected={index === j}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(m)}
              >
                <strong className="truncate">{m.name}</strong>
                <span>
                  {busy ? 'Busy' : m.id === project.team.coordinatorId ? 'Default' : 'Available'}
                </span>
                <small className="truncate">{m.prompt.slice(0, 100)}</small>
              </button>
            )
          })}
        </div>
        {!matches.length && <p role="status">No matching members</p>}
        <small>↑ ↓ Select · Enter to choose · This message only</small>
      </div>
    ),
  }
}
