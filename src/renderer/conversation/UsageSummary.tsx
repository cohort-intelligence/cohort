import { ChevronRight } from 'lucide-react'
import { useMemo } from 'react'
import type { Execution, TeamMember } from '../../shared/contracts'
import {
  formatCost,
  formatDuration,
  formatTokens,
  summarizeUsage,
  type UsageTotals,
} from '../../shared/usage'
import './usage-summary.css'

interface Props {
  executions: readonly Execution[]
  discussionId: string
  members: readonly TeamMember[]
}

const finishTimeFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function runs(count: number): string {
  return `${count} run${count === 1 ? '' : 's'}`
}

function tokens(totals: UsageTotals, kind: 'inputTokens' | 'outputTokens'): string {
  return totals.usage ? formatTokens(totals.usage[kind]) : '–'
}

function cost(totals: UsageTotals): string {
  return totals.usage?.costUsd === undefined ? '–' : formatCost(totals.usage.costUsd)
}

/** Time, tokens and reported cost of the finished runs in one discussion. */
export function UsageSummary({ executions, discussionId, members }: Props) {
  const total = useMemo(() => summarizeUsage(executions, discussionId), [executions, discussionId])
  if (!total.runs) return null
  const priced = total.usage?.costUsd !== undefined
  const cached = total.usage?.cachedInputTokens
  const finishedAt = total.lastFinishedTurnAt === null ? null : new Date(total.lastFinishedTurnAt)
  return (
    <details className="usage-summary">
      <summary>
        <span className="usage-summary-label">
          <span className="sr-only">Run details:</span>
          <ChevronRight className="timeline-chevron" size={12} aria-hidden="true" />
        </span>
        <span>{runs(total.runs)}</span>
        {finishedAt && (
          <span>
            {Number.isNaN(finishedAt.getTime()) ? (
              'Finish time unavailable'
            ) : (
              <>
                <span className="sr-only">Completed at </span>
                <time dateTime={finishedAt.toISOString()}>
                  {finishTimeFormat.format(finishedAt)}
                </time>
              </>
            )}
          </span>
        )}
        {total.usage && (
          <span>
            {formatTokens(total.usage.inputTokens)} in / {formatTokens(total.usage.outputTokens)}{' '}
            out
          </span>
        )}
        {priced && <span>{cost(total)} est.</span>}
      </summary>
      <div className="usage-summary-detail">
        <table>
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">Runs</th>
              <th scope="col">Time</th>
              <th scope="col">Input</th>
              <th scope="col">Output</th>
              {priced && (
                <th scope="col" title="Estimated by the provider">
                  Est. cost
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {total.members.map((member) => (
              <tr key={member.memberId}>
                <th scope="row">
                  {members.find((item) => item.id === member.memberId)?.name ?? member.memberId}
                </th>
                <td>{member.runs}</td>
                <td>{formatDuration(member.durationMs)}</td>
                <td>{tokens(member, 'inputTokens')}</td>
                <td>{tokens(member, 'outputTokens')}</td>
                {priced && <td>{cost(member)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {total.measuredRuns === 0 ? (
          <p>No token usage was reported for these runs.</p>
        ) : (
          total.measuredRuns < total.runs && (
            <p>
              Tokens were reported for {total.measuredRuns} of {runs(total.runs)}.
            </p>
          )
        )}
        {cached !== undefined && <p>Input includes {formatTokens(cached)} cached tokens.</p>}
      </div>
    </details>
  )
}
