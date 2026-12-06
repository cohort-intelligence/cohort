import { useEffect, useId, useMemo, useState, type KeyboardEvent, type RefObject } from 'react'
import { COMMAND } from '../../shared/command-types'
import type {
  AgentRun,
  Discussion,
  Project,
  TeamMember,
  WorkspaceCommand,
} from '../../shared/contracts'
import {
  BUILTIN_SLASH_COMMAND,
  buildReviewPrompt,
  buildSlashCommands,
  filterSlashCommands,
  parsePermissionsArgument,
  parseSlashInput,
  unavailableBuiltinReason,
  type SlashCommandItem,
} from '../../shared/slash-commands'
import type { WorkbenchTarget } from '../workbench/navigation'

export interface SlashFeedback {
  kind: 'unknown' | 'error'
  message: string
  allowPlainSend?: boolean
}

export interface SendOverride {
  content?: string
  skill?: { id: string; name: string }
}

interface Options {
  project: Project
  discussion: Discussion
  member: TeamMember | undefined
  run: AgentRun | undefined
  authenticated: boolean
  requiresCopilot: boolean
  pending: boolean
  canFollowUp: boolean
  draft: string
  composer: RefObject<HTMLTextAreaElement | null>
  changeDraft(content: string): void
  send(override?: SendOverride): Promise<void>
  command(command: WorkspaceCommand): Promise<boolean>
  setEvidence(view: WorkbenchTarget): void
  createDiscussion?(focus?: boolean, title?: string): Promise<void>
  openModelSelector(): void
  openPermissionsSelector(): void
}

function firstEnabledIndex(items: readonly SlashCommandItem[]): number {
  const enabled = items.findIndex((item) => !item.disabled)
  return enabled >= 0 ? enabled : items.length ? 0 : -1
}

export function useSlashCommands({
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
  command,
  setEvidence,
  createDiscussion,
  openModelSelector,
  openPermissionsSelector,
}: Options) {
  const listId = useId()
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [feedback, setFeedback] = useState<SlashFeedback | null>(null)

  const parsed = useMemo(() => parseSlashInput(draft), [draft])
  const allCommands = useMemo(
    () =>
      buildSlashCommands({
        project,
        discussion,
        member,
        run,
        authenticated,
        requiresCopilot,
        pending,
        canFollowUp,
      }),
    [project, discussion, member, run, authenticated, requiresCopilot, pending, canFollowUp],
  )
  const filtered = useMemo(
    () => (parsed.kind === 'command' ? filterSlashCommands(allCommands, parsed.name) : []),
    [allCommands, parsed],
  )

  const menuOpen = parsed.kind === 'command' && !parsed.hasWhitespace && dismissedDraft !== draft

  useEffect(() => {
    setFeedback(null)
    setDismissedDraft((current) => (current !== null && current !== draft ? null : current))
  }, [draft])

  useEffect(() => {
    setActiveIndex(firstEnabledIndex(filtered))
  }, [filtered])

  const clampedIndex =
    filtered.length === 0
      ? -1
      : activeIndex >= 0 && activeIndex < filtered.length
        ? activeIndex
        : firstEnabledIndex(filtered)

  const activeDescendantId =
    menuOpen && clampedIndex >= 0 ? `${listId}-option-${clampedIndex}` : undefined

  const focusComposer = (): void => {
    composer.current?.focus({ preventScroll: true })
  }

  const completeItem = (item: SlashCommandItem): void => {
    const completed = `/${item.name}${item.takesArguments ? ' ' : ''}`
    changeDraft(completed)
    setFeedback(null)
    setDismissedDraft(item.takesArguments ? null : completed)
    focusComposer()
  }

  const executeCommand = async (item: SlashCommandItem, args: string): Promise<boolean> => {
    if (item.disabled) {
      setFeedback({
        kind: 'error',
        message: item.disabledReason ?? `/${item.name} is currently unavailable.`,
      })
      return false
    }
    setFeedback(null)
    setDismissedDraft(null)

    if (item.skill) {
      await send({ content: args, skill: item.skill })
      return true
    }

    switch (item.builtin) {
      case BUILTIN_SLASH_COMMAND.stop:
        changeDraft('')
        await command({
          type: COMMAND.stopDiscussion,
          discussionId: discussion.id,
          memberId: member?.id,
        })
        focusComposer()
        return true

      case BUILTIN_SLASH_COMMAND.diff:
        changeDraft('')
        setEvidence({ kind: 'changes' })
        focusComposer()
        return true

      case BUILTIN_SLASH_COMMAND.model:
        changeDraft('')
        openModelSelector()
        return true

      case BUILTIN_SLASH_COMMAND.permissions: {
        const parsedMode = parsePermissionsArgument(args)
        if (parsedMode.kind === 'invalid') {
          setFeedback({
            kind: 'error',
            message: 'Use /permissions, /permissions manual, or /permissions allow-all.',
          })
          return false
        }
        changeDraft('')
        if (parsedMode.kind === 'open') {
          openPermissionsSelector()
          return true
        }
        await command({
          type: COMMAND.setToolMode,
          discussionId: discussion.id,
          mode: parsedMode.mode,
        })
        focusComposer()
        return true
      }

      case BUILTIN_SLASH_COMMAND.new:
        changeDraft('')
        if (createDiscussion) {
          await createDiscussion(true, args || undefined)
        } else {
          await command({
            type: COMMAND.createDiscussion,
            projectId: project.id,
            ...(args ? { title: args } : {}),
          })
        }
        return true

      case BUILTIN_SLASH_COMMAND.review:
        await send({ content: buildReviewPrompt(args) })
        return true

      case BUILTIN_SLASH_COMMAND.compact: {
        const accepted = await command({
          type: COMMAND.compactDiscussion,
          discussionId: discussion.id,
          memberId: member?.id,
          ...(args ? { focus: args } : {}),
        })
        if (accepted) {
          changeDraft('')
          focusComposer()
        }
        return accepted
      }

      default:
        return false
    }
  }

  const handleSubmit = async (): Promise<boolean> => {
    if (parsed.kind !== 'command') return false

    if (menuOpen && clampedIndex >= 0 && filtered[clampedIndex]) {
      const selected = filtered[clampedIndex]!
      if (parsed.name === selected.name || !parsed.hasWhitespace) {
        await executeCommand(selected, parsed.args)
        return true
      }
    }

    const exact = allCommands.find((item) => item.name.toLowerCase() === parsed.name)
    if (exact) {
      await executeCommand(exact, parsed.args)
      return true
    }

    const scopeReason = unavailableBuiltinReason(parsed.name, { project, discussion, run })
    if (scopeReason) {
      setFeedback({ kind: 'error', message: scopeReason })
      return true
    }

    setDismissedDraft(draft)
    setFeedback({
      kind: 'unknown',
      message: `Unknown command “/${parsed.rawName || ''}”. Edit the command or send it as a regular message.`,
      allowPlainSend: true,
    })
    return true
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing) return false

    if (menuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!filtered.length) return false
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActiveIndex((current) => {
          const base = current >= 0 && current < filtered.length ? current : 0
          return (base + delta + filtered.length) % filtered.length
        })
        return true
      }
      if (event.key === 'Tab') {
        const target = clampedIndex >= 0 ? filtered[clampedIndex] : undefined
        if (!target) return false
        event.preventDefault()
        completeItem(target)
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedDraft(draft)
        return true
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        void handleSubmit()
        return true
      }
    } else if (parsed.kind === 'command' && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void handleSubmit()
      return true
    } else if (feedback && event.key === 'Escape') {
      event.preventDefault()
      setFeedback(null)
      return true
    }

    return false
  }

  const sendAsPlainText = (): void => {
    setFeedback(null)
    setDismissedDraft(draft)
    void send()
  }

  return {
    listId,
    menuOpen,
    query: parsed.kind === 'command' ? parsed.rawName : '',
    items: filtered,
    activeIndex: clampedIndex,
    activeDescendantId,
    feedback,
    isSlashCommand: parsed.kind === 'command',
    setActiveIndex,
    selectItem: (item: SlashCommandItem) => {
      void executeCommand(item, parsed.kind === 'command' ? parsed.args : '')
    },
    handleKeyDown,
    handleSubmit,
    sendAsPlainText,
    dismissFeedback: () => setFeedback(null),
  }
}
