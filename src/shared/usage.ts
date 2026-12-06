import type { Execution, ExecutionUsage } from './contracts/runtime'

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/** Builds a valid usage record from provider numbers, or nothing when none were reported. */
export function usageOf(reported: {
  inputTokens?: unknown
  outputTokens?: unknown
  cachedInputTokens?: unknown
  reasoningTokens?: unknown
  costUsd?: unknown
}): ExecutionUsage | null {
  const inputTokens = count(reported.inputTokens)
  const outputTokens = count(reported.outputTokens)
  const cachedInputTokens = count(reported.cachedInputTokens)
  const reasoningTokens = count(reported.reasoningTokens)
  const costUsd =
    typeof reported.costUsd === 'number' &&
    Number.isFinite(reported.costUsd) &&
    reported.costUsd > 0
      ? reported.costUsd
      : 0
  if (!inputTokens && !outputTokens && !cachedInputTokens && !reasoningTokens && !costUsd)
    return null
  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens ? { cachedInputTokens } : {}),
    ...(reasoningTokens ? { reasoningTokens } : {}),
    ...(costUsd ? { costUsd } : {}),
  }
}

export function addUsage(
  total: ExecutionUsage | undefined,
  increment: ExecutionUsage,
): ExecutionUsage {
  if (!total) return { ...increment }
  const optional = (first: number | undefined, second: number | undefined) =>
    first === undefined && second === undefined ? undefined : (first ?? 0) + (second ?? 0)
  const cachedInputTokens = optional(total.cachedInputTokens, increment.cachedInputTokens)
  const reasoningTokens = optional(total.reasoningTokens, increment.reasoningTokens)
  const costUsd = optional(total.costUsd, increment.costUsd)
  return {
    inputTokens: total.inputTokens + increment.inputTokens,
    outputTokens: total.outputTokens + increment.outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  }
}

export interface UsageTotals {
  /** Finished invocations, including failed and interrupted ones. */
  runs: number
  /**
   * Time spent in invocations. A member counts each of its own; the discussion
   * counts only turns without a parent, because delegated work runs inside one.
   */
  durationMs: number
  /** How many of the invocations reported token usage. */
  measuredRuns: number
  usage: ExecutionUsage | null
}

export interface MemberUsage extends UsageTotals {
  memberId: string
}

export interface DiscussionUsage extends UsageTotals {
  /** End time of the latest finished top-level invocation, excluding delegated work. */
  lastFinishedTurnAt: number | null
  members: MemberUsage[]
}

function emptyTotals(): UsageTotals {
  return { runs: 0, durationMs: 0, measuredRuns: 0, usage: null }
}

function record(totals: UsageTotals, execution: Execution, durationMs: number): void {
  totals.runs += 1
  totals.durationMs += durationMs
  if (execution.usage) {
    totals.measuredRuns += 1
    totals.usage = addUsage(totals.usage ?? undefined, execution.usage)
  }
}

/** Totals for the finished invocations of one discussion, with members in first-run order. */
export function summarizeUsage(
  executions: readonly Execution[],
  discussionId: string,
): DiscussionUsage {
  const total = emptyTotals()
  const members = new Map<string, MemberUsage>()
  let lastFinishedTurnAt: number | null = null
  for (const execution of executions) {
    if (execution.discussionId !== discussionId || execution.completedAt === null) continue
    const topLevel = execution.parentRunId === null
    if (topLevel && (lastFinishedTurnAt === null || execution.completedAt > lastFinishedTurnAt)) {
      lastFinishedTurnAt = execution.completedAt
    }
    let member = members.get(execution.memberId)
    if (!member) {
      member = { memberId: execution.memberId, ...emptyTotals() }
      members.set(execution.memberId, member)
    }
    const durationMs = Math.max(0, execution.completedAt - execution.startedAt)
    record(total, execution, topLevel ? durationMs : 0)
    record(member, execution, durationMs)
  }
  return { ...total, lastFinishedTurnAt, members: [...members.values()] }
}

export function formatTokens(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 999_950) return `${(value / 1_000).toFixed(1)}k`
  return `${(value / 1_000_000).toFixed(2)}M`
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return '<1s'
  const seconds = Math.round(milliseconds / 1_000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}
