import { effectivePluginIds } from './agent-settings'
import type { AgentRun, Discussion, Project, TeamMember } from './contracts'
import { MESSAGE_KIND, MESSAGE_STATUS } from './conversation-values'
import { isPersonal } from './personal'
import { AGENT_RUN_OWNER, AGENT_RUN_PHASE } from './runtime-values'
import { PLUGIN_TYPE } from './team-values'
import { TOOL_MODE, type ToolMode } from './tool-settings'

export const SLASH_COMMAND_GROUP = {
  commands: 'commands',
  skills: 'skills',
} as const
export type SlashCommandGroup = (typeof SLASH_COMMAND_GROUP)[keyof typeof SLASH_COMMAND_GROUP]

export const BUILTIN_SLASH_COMMAND = {
  compact: 'compact',
  review: 'review',
  new: 'new',
  model: 'model',
  permissions: 'permissions',
  diff: 'diff',
  stop: 'stop',
} as const
export type BuiltinSlashCommandName =
  (typeof BUILTIN_SLASH_COMMAND)[keyof typeof BUILTIN_SLASH_COMMAND]

const RESERVED_COMMAND_NAMES = new Set<string>(Object.values(BUILTIN_SLASH_COMMAND))

export interface SlashCommandItem {
  id: string
  name: string
  group: SlashCommandGroup
  description: string
  argumentHint?: string
  takesArguments?: boolean
  disabled?: boolean
  disabledReason?: string
  builtin?: BuiltinSlashCommandName
  skill?: {
    id: string
    name: string
  }
}

export type ParsedSlashInput =
  | { kind: 'none' }
  | { kind: 'path' }
  | {
      kind: 'command'
      name: string
      rawName: string
      args: string
      hasWhitespace: boolean
      tokenEnd: number
    }

export function parseSlashInput(text: string): ParsedSlashInput {
  if (!text.startsWith('/')) return { kind: 'none' }
  const whitespace = text.search(/\s/)
  const tokenEnd = whitespace === -1 ? text.length : whitespace
  const rawName = text.slice(1, tokenEnd)
  if (rawName.includes('/')) return { kind: 'path' }
  return {
    kind: 'command',
    name: rawName.toLowerCase(),
    rawName,
    args: whitespace === -1 ? '' : text.slice(whitespace).trim(),
    hasWhitespace: whitespace !== -1,
    tokenEnd,
  }
}

export function normalizeSkillSlug(name: string, fallbackId: string): string {
  const clean = (value: string): string =>
    value
      .trim()
      .toLowerCase()
      .replace(/[\s/\\]+/g, '-')
      .replace(/[^\p{L}\p{N}_:.-]+/gu, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '')
  return clean(name) || clean(fallbackId) || 'skill'
}

export interface SlashCommandContext {
  project: Project
  discussion: Discussion
  member: TeamMember | undefined
  run: AgentRun | undefined
  authenticated: boolean
  requiresCopilot: boolean
  pending: boolean
  canFollowUp: boolean
  hasCompactableHistory?: boolean
}

export function hasCompactableDiscussionHistory(
  discussion: Discussion,
  memberId: string | undefined,
): boolean {
  if (!memberId) return false
  const relevant = discussion.messages.filter(
    (item) =>
      item.status === MESSAGE_STATUS.complete &&
      item.kind !== MESSAGE_KIND.reasoning &&
      !item.queued &&
      (item.memberId === memberId || item.recipientId === memberId),
  )
  let lastCompaction = -1
  for (let index = relevant.length - 1; index >= 0; index--) {
    if (relevant[index]?.kind === MESSAGE_KIND.compaction) {
      lastCompaction = index
      break
    }
  }
  return relevant
    .slice(lastCompaction + 1)
    .some((item) => item.kind !== MESSAGE_KIND.compaction && item.content.trim().length > 0)
}

export function buildSlashCommands(context: SlashCommandContext): SlashCommandItem[] {
  const { project, discussion, member, run, authenticated, requiresCopilot, pending, canFollowUp } =
    context
  const personal = isPersonal(project)
  const isGitProject = !personal && Boolean(project.workspace?.repositoryPath)
  const activeDiscussionRun = Boolean(
    run &&
    run.owner === AGENT_RUN_OWNER.user &&
    run.phase === AGENT_RUN_PHASE.discussion &&
    run.discussionId === discussion.id,
  )
  const hasCompactable =
    context.hasCompactableHistory ?? hasCompactableDiscussionHistory(discussion, member?.id)
  const sendBlockedReason = !member
    ? 'Choose an Agent first.'
    : !authenticated && requiresCopilot
      ? `Connect ${personal ? 'a model provider' : 'Copilot'} first.`
      : run && !canFollowUp
        ? `${member.name} is busy. Wait for it to finish.`
        : pending
          ? 'Wait for the current action to finish.'
          : undefined
  const compactBlockedReason = !member
    ? 'Choose an Agent first.'
    : !authenticated && requiresCopilot
      ? `Connect ${personal ? 'a model provider' : 'Copilot'} first.`
      : run
        ? 'Wait for the active response to finish before compacting.'
        : pending
          ? 'Wait for the current action to finish.'
          : !hasCompactable
            ? 'Send at least one message before compacting this discussion.'
            : undefined

  const commands: SlashCommandItem[] = []

  if (activeDiscussionRun) {
    commands.push({
      id: 'builtin:stop',
      name: BUILTIN_SLASH_COMMAND.stop,
      builtin: BUILTIN_SLASH_COMMAND.stop,
      group: SLASH_COMMAND_GROUP.commands,
      description: 'Stop the active response in this discussion',
    })
  }

  commands.push({
    id: 'builtin:compact',
    name: BUILTIN_SLASH_COMMAND.compact,
    builtin: BUILTIN_SLASH_COMMAND.compact,
    group: SLASH_COMMAND_GROUP.commands,
    argumentHint: '[focus]',
    takesArguments: true,
    description: 'Summarize earlier turns into a compact checkpoint',
    disabled: Boolean(compactBlockedReason),
    disabledReason: compactBlockedReason,
  })

  if (isGitProject) {
    commands.push({
      id: 'builtin:review',
      name: BUILTIN_SLASH_COMMAND.review,
      builtin: BUILTIN_SLASH_COMMAND.review,
      group: SLASH_COMMAND_GROUP.commands,
      argumentHint: '[focus]',
      takesArguments: true,
      description: 'Run a read-only code review of uncommitted changes',
      disabled: Boolean(sendBlockedReason),
      disabledReason: sendBlockedReason,
    })
  }

  commands.push(
    {
      id: 'builtin:new',
      name: BUILTIN_SLASH_COMMAND.new,
      builtin: BUILTIN_SLASH_COMMAND.new,
      group: SLASH_COMMAND_GROUP.commands,
      argumentHint: personal ? undefined : '[title]',
      takesArguments: !personal,
      description: personal ? 'Start a new Instant chat' : 'Start a new discussion',
      disabled: pending,
      disabledReason: pending ? 'Wait for the current action to finish.' : undefined,
    },
    {
      id: 'builtin:model',
      name: BUILTIN_SLASH_COMMAND.model,
      builtin: BUILTIN_SLASH_COMMAND.model,
      group: SLASH_COMMAND_GROUP.commands,
      description: 'Open the Provider and model selector',
    },
    {
      id: 'builtin:permissions',
      name: BUILTIN_SLASH_COMMAND.permissions,
      builtin: BUILTIN_SLASH_COMMAND.permissions,
      group: SLASH_COMMAND_GROUP.commands,
      argumentHint: '[manual|allow-all]',
      takesArguments: true,
      description: 'Open tool permissions or switch approval mode',
      disabled: pending,
      disabledReason: pending ? 'Wait for the current action to finish.' : undefined,
    },
  )

  if (isGitProject) {
    commands.push({
      id: 'builtin:diff',
      name: BUILTIN_SLASH_COMMAND.diff,
      builtin: BUILTIN_SLASH_COMMAND.diff,
      group: SLASH_COMMAND_GROUP.commands,
      description: 'Open Git Diffs in the workspace workbench',
    })
  }

  if (member) {
    const assigned = effectivePluginIds(project.team, member)
    const usedNames = new Set<string>(RESERVED_COMMAND_NAMES)
    const skills = project.team.plugins.filter(
      (plugin) => plugin.type === PLUGIN_TYPE.skill && plugin.enabled && assigned.has(plugin.id),
    )
    for (const skill of skills) {
      const baseSlug = normalizeSkillSlug(skill.name, skill.id)
      let name = baseSlug
      if (usedNames.has(name)) {
        name = `skill:${baseSlug}`
        let suffix = 2
        while (usedNames.has(name)) {
          name = `skill:${baseSlug}-${suffix}`
          suffix++
        }
      }
      usedNames.add(name)
      commands.push({
        id: `skill:${skill.id}`,
        name,
        group: SLASH_COMMAND_GROUP.skills,
        argumentHint: '[instructions]',
        takesArguments: true,
        description: `Invoke assigned Skill “${skill.name}”`,
        disabled: Boolean(sendBlockedReason),
        disabledReason: sendBlockedReason,
        skill: { id: skill.id, name: skill.name },
      })
    }
  }

  return commands
}

export function unavailableBuiltinReason(
  name: string,
  context: Pick<SlashCommandContext, 'project' | 'discussion' | 'run'>,
): string | null {
  const normalized = name.toLowerCase()
  const personal = isPersonal(context.project)
  const isGitProject = !personal && Boolean(context.project.workspace?.repositoryPath)
  if (normalized === BUILTIN_SLASH_COMMAND.diff || normalized === BUILTIN_SLASH_COMMAND.review) {
    if (personal) return `/${normalized} is only available in Git project workspaces.`
    if (!isGitProject) return `/${normalized} requires a Git repository.`
  }
  if (normalized === BUILTIN_SLASH_COMMAND.stop) {
    const active = Boolean(
      context.run &&
      context.run.owner === AGENT_RUN_OWNER.user &&
      context.run.phase === AGENT_RUN_PHASE.discussion &&
      context.run.discussionId === context.discussion.id,
    )
    if (!active) return 'There is no active response to stop.'
  }
  return null
}

export function filterSlashCommands(
  commands: readonly SlashCommandItem[],
  query: string,
): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...commands]
  const scored: { item: SlashCommandItem; rank: number; index: number }[] = []
  commands.forEach((item, index) => {
    const name = item.name.toLowerCase()
    const skillName = item.skill?.name.toLowerCase() ?? ''
    const description = item.description.toLowerCase()
    let rank = -1
    if (name === normalized) rank = 0
    else if (name.startsWith(normalized)) rank = 1
    else if (skillName.startsWith(normalized)) rank = 2
    else if (name.includes(normalized) || skillName.includes(normalized)) rank = 3
    else if (description.includes(normalized)) rank = 4
    if (rank >= 0) scored.push({ item, rank, index })
  })
  scored.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return scored.map((entry) => entry.item)
}

export function parsePermissionsArgument(
  args: string,
): { kind: 'open' } | { kind: 'mode'; mode: ToolMode } | { kind: 'invalid' } {
  const normalized = args.trim().toLowerCase()
  if (!normalized) return { kind: 'open' }
  if (normalized === 'manual' || normalized === 'ask') {
    return { kind: 'mode', mode: TOOL_MODE.manual }
  }
  if (normalized === 'allow-all' || normalized === 'allow_all' || normalized === 'allowall') {
    return { kind: 'mode', mode: TOOL_MODE.allowAll }
  }
  return { kind: 'invalid' }
}

export function buildReviewPrompt(focus?: string): string {
  const trimmed = focus?.trim()
  return [
    'Perform a read-only code review of the current uncommitted changes and working-tree diff in this workspace.',
    'Inspect the diff and relevant surrounding files before reporting findings. Focus on bugs, logic errors, regressions, edge cases, and missing tests.',
    'Do not edit files or modify repository state.',
    trimmed ? `Additional review focus: ${trimmed}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function buildCompactionPrompt(focus?: string): string {
  const trimmed = focus?.trim()
  return [
    'Summarize the earlier conversation turns into a concise, self-contained compaction checkpoint for continuing this discussion.',
    'Do not call any tools or edit any files. Rely only on the conversation history already provided.',
    'Preserve:',
    '- The user’s active goals and constraints',
    '- Concrete decisions, conclusions, and answers already reached',
    '- Files, symbols, commands, or artifacts created/modified/referenced',
    '- Unresolved issues, blockers, or pending next steps',
    trimmed ? `Prioritize retaining details about: ${trimmed}` : '',
    'Keep the summary tightly structured and factual so future turns can resume seamlessly without re-reading earlier messages.',
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildSkillInvocationPrompt(
  skill: { id: string; name: string },
  instructions: string,
): string {
  const body =
    instructions.trim() ||
    `Apply the "${skill.name}" Skill to the current conversation and workspace.`
  return [
    `[Explicit Skill request: Load and follow the assigned Skill "${skill.name}" (skillId: "${skill.id}") using the read_skill tool or assigned Skill instructions before answering. Do not assume extra tool permissions beyond Cohort's configured approvals.]`,
    body,
  ].join('\n\n')
}
