import type { ExecutionUsage } from '../../src/shared/contracts'
import { summarizeError } from '../../src/shared/error-summary'
import { formatCost, formatDuration, formatTokens, type MemberUsage } from '../../src/shared/usage'
import type { Scheme } from './schemes'
import type { TaskKind } from './tasks'

export type Outcome = 'passed' | 'failed' | 'error' | 'timeout'

export interface TaskResult {
  taskId: string
  kind: TaskKind
  scheme: Scheme
  /**
   * `passed`/`failed` is the verdict of the hidden tests after a normal run;
   * `error` means the discussion itself failed, `timeout` that it was stopped.
   */
  outcome: Outcome
  /** The hidden tests passed, whatever happened to the discussion. */
  verified: boolean
  error: string | null
  /** Wall-clock time from sending the task until the discussion was idle. */
  durationMs: number
  runs: number
  /** Runs started by another Agent: evidence that a team actually collaborated. */
  delegatedRuns: number
  measuredRuns: number
  usage: ExecutionUsage | null
  members: MemberUsage[]
  /** Questions and permission requests answered automatically. */
  answeredPrompts: number
  verification: string
}

export interface SchemeSummary {
  scheme: Scheme
  tasks: number
  passed: number
  /** Share of tasks whose outcome is `passed`, from 0 to 1. */
  successRate: number
  errors: number
  timeouts: number
  medianDurationMs: number | null
  medianRuns: number | null
  /** How many results reported token usage; medians below cover only those. */
  measured: number
  medianInputTokens: number | null
  medianOutputTokens: number | null
  /** How many results reported a cost; the median covers only those. */
  priced: number
  medianCostUsd: number | null
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((first, second) => first - second)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export function summarize(results: readonly TaskResult[]): SchemeSummary[] {
  const schemes = [...new Set(results.map((result) => result.scheme))]
  return schemes.map((scheme) => {
    const own = results.filter((result) => result.scheme === scheme)
    const passed = own.filter((result) => result.outcome === 'passed').length
    const usages = own.flatMap((result) => (result.usage ? [result.usage] : []))
    const costs = usages.flatMap((usage) => (usage.costUsd === undefined ? [] : [usage.costUsd]))
    return {
      scheme,
      tasks: own.length,
      passed,
      successRate: own.length ? passed / own.length : 0,
      errors: own.filter((result) => result.outcome === 'error').length,
      timeouts: own.filter((result) => result.outcome === 'timeout').length,
      medianDurationMs: median(own.map((result) => result.durationMs)),
      medianRuns: median(own.map((result) => result.runs)),
      measured: usages.length,
      medianInputTokens: median(usages.map((usage) => usage.inputTokens)),
      medianOutputTokens: median(usages.map((usage) => usage.outputTokens)),
      priced: costs.length,
      medianCostUsd: median(costs),
    }
  })
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)))
  return rows.map((row) =>
    row
      .map((cell, column) =>
        column ? cell.padStart(widths[column]!) : cell.padEnd(widths[column]!),
      )
      .join('  ')
      .trimEnd(),
  )
}

/** A plain-text summary: one row per scheme, then every task that did not pass. */
export function renderSummary(results: readonly TaskResult[]): string {
  const dash = '–'
  const rows = summarize(results).map((summary) => [
    summary.scheme,
    `${summary.passed}/${summary.tasks}`,
    `${Math.round(summary.successRate * 100)}%`,
    String(summary.errors),
    String(summary.timeouts),
    summary.medianDurationMs === null ? dash : formatDuration(summary.medianDurationMs),
    summary.medianRuns === null ? dash : String(summary.medianRuns),
    summary.medianInputTokens === null ? dash : formatTokens(Math.round(summary.medianInputTokens)),
    summary.medianOutputTokens === null
      ? dash
      : formatTokens(Math.round(summary.medianOutputTokens)),
    summary.medianCostUsd === null ? dash : formatCost(summary.medianCostUsd),
    `${summary.measured}/${summary.tasks}`,
  ])
  const lines = table([
    [
      'Scheme',
      'Passed',
      'Rate',
      'Errors',
      'Timeouts',
      'Time',
      'Runs',
      'Input',
      'Output',
      'Cost',
      'Measured',
    ],
    ...rows,
  ])
  const problems = results
    .filter((result) => result.outcome !== 'passed')
    .map(
      (result) =>
        `  ${result.scheme} / ${result.taskId}: ${result.outcome}` +
        (result.error
          ? ` (${summarizeError(result.error).summary.replace(/\s+/g, ' ').trim()})`
          : ''),
    )
  return [
    ...lines,
    '',
    'Time, runs, tokens and cost are medians per task. Tokens and cost cover only the',
    'tasks counted under Measured; cost is whatever the provider itself reported.',
    ...(problems.length ? ['', 'Not passed:', ...problems] : []),
  ].join('\n')
}
