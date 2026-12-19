import { useCallback, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  FolderTree,
  GitCompareArrows,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelsTopLeft,
  Plus,
  SquareTerminal,
  X,
} from 'lucide-react'
import {
  WORKBENCH_TOOLS,
  workbenchTabLabel,
  workbenchToolLabel,
  type WorkbenchTool,
} from '../../shared/workbench'
import type { Workbench } from './useWorkbench'
import { useElementWidth } from './useElementWidth'

function ToolIcon({ tool, size = 15 }: { tool: WorkbenchTool; size?: number }) {
  const Icon = { files: FolderTree, terminal: SquareTerminal, 'git-diffs': GitCompareArrows }[tool]
  return <Icon size={size} />
}

function menuKeys(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'Tab') {
    event.currentTarget.hidePopover()
    return
  }
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button[role^="menuitem"]:not(:disabled)',
    ),
  ]
  const index = buttons.findIndex((button) => button === document.activeElement)
  let next: number
  if (event.key === 'ArrowDown') next = (index + 1) % buttons.length
  else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = buttons.length - 1
  else return
  event.preventDefault()
  buttons[next]?.focus()
}

export function ToolPicker({
  open,
  disabled,
  add = false,
  personal = false,
}: {
  open(tool: WorkbenchTool): void
  disabled: boolean
  add?: boolean
  personal?: boolean
}) {
  const id = useId()
  const popup = useRef<HTMLDivElement>(null)
  return (
    <>
      <button
        className="icon-button workbench-tool-picker"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={add ? 'Add workspace tool' : 'Workspace tools'}
        title={add ? 'Add workspace tool' : 'Workspace tools'}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (!popup.current?.matches(':popover-open')) event.currentTarget.click()
          }
        }}
      >
        {add ? (
          <Plus size={16} />
        ) : (
          <>
            <PanelsTopLeft size={16} />
            <span>Tools</span>
            <ChevronDown size={12} />
          </>
        )}
      </button>
      <div
        id={id}
        ref={popup}
        popover="auto"
        className="workbench-tool-menu"
        role="menu"
        aria-label="Workspace tools"
        onToggle={(event) => {
          if (event.newState === 'open')
            popup.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
        }}
        onKeyDown={menuKeys}
      >
        {WORKBENCH_TOOLS.filter((tool) => !personal || tool === 'terminal').map((tool) => (
          <button
            key={tool}
            role="menuitem"
            onClick={() => {
              popup.current?.hidePopover()
              open(tool)
            }}
          >
            <ToolIcon tool={tool} size={17} />
            <span>{workbenchToolLabel(tool)}</span>
            <small>
              {
                {
                  files: 'Browse and preview source',
                  terminal: personal
                    ? 'Interactive shell in your home folder'
                    : 'Interactive project shell',
                  'git-diffs': 'Review, stage, commit and push changes',
                }[tool]
              }
            </small>
          </button>
        ))}
      </div>
    </>
  )
}

export function WorkbenchTools({
  workbench,
  fullscreen,
  open,
  hide,
}: {
  workbench: Workbench
  fullscreen: boolean
  open(tool: WorkbenchTool): void
  hide(): void
}) {
  const { id, view } = workbench
  const tabs = view.tabs
  const [strip, width] = useElementWidth()
  const popup = useRef<HTMLDivElement>(null)
  const focusTab = useRef(false)
  // Reserve the add button (and its gap) inside the strip; only reserve the overflow trigger when tabs don't fit.
  const gap = 4
  const addReserve = 32 + gap
  const available = Math.max(0, width - addReserve)
  const capacity = (space: number): number => Math.floor((space + gap) / (80 + gap))
  const count =
    tabs.length <= capacity(available) ? tabs.length : Math.max(1, capacity(available - 32 - gap))
  const first = Math.max(
    0,
    Math.min(tabs.findIndex((tab) => tab.id === view.active) - count + 1, tabs.length - count),
  )
  const isOverflowed = (index: number): boolean => index < first || index >= first + count
  const overflowed = tabs.filter((_, index) => isOverflowed(index))
  const expandedLabel = view.expanded ? 'Restore split view' : 'Expand workspace tool'
  const expand = (): void =>
    workbench.change((previous) => ({
      ...previous,
      expanded: !previous.expanded,
    }))
  const activate = (tab: string, focus = false): void => {
    focusTab.current = focus
    workbench.change((previous) => ({ ...previous, active: tab }))
  }
  const restoreTabFocusOnRemoval = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (document.activeElement === button) focusTab.current = true
    }
  }, [])
  useLayoutEffect(() => {
    if (!focusTab.current) return
    document.getElementById(`${id}-tab-${view.active}`)?.focus({ preventScroll: true })
    if (popup.current?.matches(':popover-open')) popup.current.hidePopover()
    focusTab.current = false
  }, [id, view, width])
  return (
    <div className="workbench-header">
      {fullscreen && (
        <button
          className="icon-button workbench-back"
          aria-label="Back to conversation"
          title="Back to conversation"
          onClick={hide}
        >
          <ArrowLeft size={16} />
        </button>
      )}
      <div className="workbench-tab-strip" ref={strip}>
        <div
          className="workbench-tabs"
          role="tablist"
          aria-label="Workspace tool tabs"
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
            const index = tabs.findIndex((tab) => tab.id === view.active)
            if (event.key === 'Delete' && view.active) {
              event.preventDefault()
              workbench.closeTab(view.active)
              return
            }
            let next: number
            if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
            else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
            else if (event.key === 'Home') next = 0
            else if (event.key === 'End') next = tabs.length - 1
            else return
            const tab = tabs[next]
            if (!tab) return
            event.preventDefault()
            activate(tab.id, true)
          }}
        >
          {tabs.map((tab, index) => (
            <div
              className={`workbench-tab${view.active === tab.id ? ' active' : ''}`}
              role="presentation"
              key={tab.id}
              hidden={isOverflowed(index)}
            >
              <button
                id={`${id}-tab-${tab.id}`}
                className="icon-button workbench-tab-button"
                role="tab"
                aria-selected={view.active === tab.id}
                aria-controls={`${id}-panel-${tab.id}`}
                aria-label={workbenchTabLabel(tab, tabs)}
                aria-keyshortcuts="Delete"
                title={workbenchTabLabel(tab, tabs)}
                tabIndex={view.active === tab.id ? 0 : -1}
                onClick={() => activate(tab.id)}
              >
                <ToolIcon tool={tab.kind} />
                <span className="workbench-tab-label">{workbenchTabLabel(tab, tabs)}</span>
                {tabs.some((other) => other.kind === tab.kind && other.id !== tab.id) && (
                  <span className="workbench-tab-ordinal" aria-hidden="true">
                    {tab.ordinal}
                  </span>
                )}
              </button>
              <button
                className="icon-button workbench-tab-close"
                aria-label={`Close ${workbenchTabLabel(tab, tabs)} tab`}
                title={`Close ${workbenchTabLabel(tab, tabs)} tab (Delete)`}
                tabIndex={-1}
                onClick={() => workbench.closeTab(tab.id)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
        {overflowed.length > 0 && (
          <>
            <button
              ref={restoreTabFocusOnRemoval}
              className="icon-button workbench-tabs-more"
              popoverTarget={`${id}-tabs-menu`}
              aria-haspopup="menu"
              aria-label="Show hidden workspace tabs"
              title="Show hidden workspace tabs"
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  if (!popup.current?.matches(':popover-open')) event.currentTarget.click()
                }
              }}
            >
              <ChevronDown size={15} aria-hidden="true" />
            </button>
            <div
              id={`${id}-tabs-menu`}
              ref={popup}
              popover="auto"
              className="workbench-tool-menu workbench-tabs-menu"
              role="menu"
              aria-label="Hidden workspace tabs"
              onToggle={(event) => {
                if (event.newState === 'open')
                  popup.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
              }}
              onKeyDown={menuKeys}
            >
              {overflowed.map((tab) => (
                <button
                  key={tab.id}
                  ref={restoreTabFocusOnRemoval}
                  role="menuitem"
                  onClick={() => activate(tab.id, true)}
                >
                  <ToolIcon tool={tab.kind} />
                  <span>{workbenchTabLabel(tab, tabs)}</span>
                </button>
              ))}
            </div>
          </>
        )}
        <ToolPicker add personal={workbench.personal} disabled={!workbench.context} open={open} />
      </div>
      <div className="workbench-header-actions">
        <button
          className="icon-button workbench-expand"
          aria-label={expandedLabel}
          title={expandedLabel}
          aria-pressed={view.expanded}
          disabled={!workbench.context || workbench.dimensions.compact}
          onClick={expand}
        >
          {view.expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button
          className="icon-button workbench-hide"
          aria-label="Hide workspace tools"
          title="Hide workspace tools (keeps terminals running)"
          onClick={hide}
        >
          <PanelRightClose size={16} />
        </button>
      </div>
    </div>
  )
}
