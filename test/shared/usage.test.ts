import { describe, expect, it } from 'vitest'
import { executionFixture } from '../support/renderer'
import { executionSchema, type Execution } from '../../src/shared/contracts'
import {
  addUsage,
  formatCost,
  formatDuration,
  formatTokens,
  summarizeUsage,
  usageOf,
} from '../../src/shared/usage'

function execution(overrides: Partial<Execution>): Execution {
  return { ...executionFixture(), ...overrides }
}

describe('reported usage', () => {
  it('accepts executions with and without usage and rejects impossible counts', () => {
    expect(executionSchema.parse(executionFixture())).not.toHaveProperty('usage')
    const usage = { inputTokens: 10, outputTokens: 2, reasoningTokens: 1, costUsd: 0.001 }
    expect(executionSchema.parse({ ...executionFixture(), usage }).usage).toEqual(usage)
    for (const invalid of [
      { inputTokens: -1, outputTokens: 0 },
      { inputTokens: 1.5, outputTokens: 0 },
      { inputTokens: 1, outputTokens: 0, costUsd: -0.1 },
      { inputTokens: 1 },
    ])
      expect(executionSchema.safeParse({ ...executionFixture(), usage: invalid }).success).toBe(
        false,
      )
  })

  it('builds a record only from real provider numbers', () => {
    expect(usageOf({})).toBeNull()
    expect(usageOf({ inputTokens: 0, outputTokens: 0, costUsd: 0 })).toBeNull()
    expect(usageOf({ inputTokens: Number.NaN, outputTokens: undefined, costUsd: '1' })).toBeNull()
    expect(usageOf({ inputTokens: 12.4, outputTokens: -3, cachedInputTokens: 5 })).toEqual({
      inputTokens: 12,
      outputTokens: 0,
      cachedInputTokens: 5,
    })
    const complete = usageOf({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
      reasoningTokens: 8,
      costUsd: 0.0031,
    })
    expect(complete).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
      reasoningTokens: 8,
      costUsd: 0.0031,
    })
    expect(executionSchema.shape.usage.parse(complete)).toEqual(complete)
  })

  it('adds increments without inventing fields that were never reported', () => {
    const first = { inputTokens: 900, outputTokens: 40 }
    expect(addUsage(undefined, first)).toEqual(first)
    expect(addUsage(undefined, first)).not.toBe(first)
    expect(addUsage(first, { inputTokens: 100, outputTokens: 10 })).toEqual({
      inputTokens: 1_000,
      outputTokens: 50,
    })
    expect(
      addUsage(first, { inputTokens: 100, outputTokens: 10, cachedInputTokens: 80, costUsd: 0.5 }),
    ).toEqual({ inputTokens: 1_000, outputTokens: 50, cachedInputTokens: 80, costUsd: 0.5 })
  })

  it('totals finished invocations of one discussion and groups them by member in first-run order', () => {
    const executions = [
      execution({
        id: 'a',
        memberId: 'coordinator',
        startedAt: 1_000,
        completedAt: 4_000,
        usage: { inputTokens: 1_000, outputTokens: 100, costUsd: 0.02 },
      }),
      execution({
        id: 'b',
        memberId: 'implementer',
        parentRunId: 'a',
        startedAt: 1_500,
        completedAt: 3_500,
        status: 'failed',
        usage: { inputTokens: 5_000, outputTokens: 700, cachedInputTokens: 4_000 },
      }),
      execution({ id: 'c', memberId: 'coordinator', startedAt: 12_000, completedAt: 13_500 }),
      execution({ id: 'running', memberId: 'reviewer', startedAt: 13_000, completedAt: null }),
      execution({
        id: 'other',
        discussionId: 'other-discussion',
        usage: { inputTokens: 9, outputTokens: 9 },
      }),
    ]
    // The delegated run happened inside its parent's turn, so the discussion does not add it again.
    expect(summarizeUsage(executions, 'discussion')).toEqual({
      runs: 3,
      durationMs: 4_500,
      lastFinishedTurnAt: 13_500,
      measuredRuns: 2,
      usage: { inputTokens: 6_000, outputTokens: 800, cachedInputTokens: 4_000, costUsd: 0.02 },
      members: [
        {
          memberId: 'coordinator',
          runs: 2,
          durationMs: 4_500,
          measuredRuns: 1,
          usage: { inputTokens: 1_000, outputTokens: 100, costUsd: 0.02 },
        },
        {
          memberId: 'implementer',
          runs: 1,
          durationMs: 2_000,
          measuredRuns: 1,
          usage: { inputTokens: 5_000, outputTokens: 700, cachedInputTokens: 4_000 },
        },
      ],
    })
    expect(summarizeUsage(executions, 'missing')).toEqual({
      runs: 0,
      durationMs: 0,
      lastFinishedTurnAt: null,
      measuredRuns: 0,
      usage: null,
      members: [],
    })
  })

  it('uses the latest finished top-level turn even when newer delegated work has finished', () => {
    const delegated = execution({
      id: 'delegated',
      parentRunId: 'running',
      completedAt: 9_000,
    })
    const running = execution({ id: 'running', completedAt: null, status: 'running' })
    const executions = [
      execution({ id: 'latest', completedAt: 8_000 }),
      delegated,
      execution({ id: 'earlier', completedAt: 5_000 }),
      running,
      execution({ id: 'other', discussionId: 'other-discussion', completedAt: 10_000 }),
    ]
    expect(summarizeUsage(executions, 'discussion').lastFinishedTurnAt).toBe(8_000)
    expect(summarizeUsage([delegated, running], 'discussion').lastFinishedTurnAt).toBeNull()
  })

  it('formats counts, durations and costs compactly', () => {
    expect([0, 999, 1_000, 12_345, 999_949, 999_950, 2_500_000].map(formatTokens)).toEqual([
      '0',
      '999',
      '1.0k',
      '12.3k',
      '999.9k',
      '1.00M',
      '2.50M',
    ])
    expect(
      [0, 999, 1_000, 59_400, 59_600, 125_000, 3_600_000, 5_400_000].map(formatDuration),
    ).toEqual(['<1s', '<1s', '1s', '59s', '1m 0s', '2m 5s', '1h 0m', '1h 30m'])
    expect([0.0004, 0.01, 0.126, 12].map(formatCost)).toEqual([
      '<$0.01',
      '$0.01',
      '$0.13',
      '$12.00',
    ])
  })
})
