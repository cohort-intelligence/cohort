import { access } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import type {
  Harness,
  HarnessTools,
  RunCallbacks,
  RunContext,
} from '../../src/main/agents/interfaces/invocation'
import { effectiveModel, effectiveProvider } from '../../src/shared/agent-settings'
import { runTask } from './driver'
import { parseOptions } from './options'
import { median, renderSummary, summarize, type TaskResult } from './report'
import { schemeTeam, type SchemeModels } from './schemes'
import { loadTasks, TASK_KINDS, type EvalTask } from './tasks'
import {
  applySolution,
  prepareWorkspace,
  removeWorkspace,
  runProjectTests,
  verifyWorkspace,
} from './workspace'

type Script = (
  context: RunContext,
  tools: HarnessTools,
  callbacks: RunCallbacks,
  prompt: string,
) => Promise<void>

/** A runtime that follows a script instead of calling a model. */
class ScriptedHarness implements Harness {
  readonly calls: { context: RunContext; prompt: string }[] = []
  constructor(private readonly script: Script) {}
  async connect() {
    return { status: 'ready' as const, authenticated: true, error: null, models: [] }
  }
  async resetAccount(): Promise<void> {}
  async run(
    context: RunContext,
    prompt: string,
    tools: HarnessTools,
    callbacks: RunCallbacks,
  ): Promise<void> {
    this.calls.push({ context, prompt })
    await this.script(context, tools, callbacks, prompt)
  }
  async abort(): Promise<void> {}
  async stop(): Promise<void> {}
}

async function call(tools: HarnessTools, name: string, args: unknown): Promise<unknown> {
  const tool = tools.find((entry) => entry.name === name)
  if (!tool?.handler) throw new Error(`Missing tool ${name}`)
  return tool.handler(args, {
    sessionId: 'eval',
    toolCallId: `eval-${name}`,
    toolName: name,
    arguments: args,
  })
}

const models: SchemeModels = {
  primary: { provider: 'codex', model: 'primary-model' },
  reviewer: { provider: 'claude-code', model: 'review-model' },
}

async function task(id: string): Promise<EvalTask> {
  return (await loadTasks([id]))[0]!
}

function result(overrides: Partial<TaskResult>): TaskResult {
  return {
    taskId: 'task',
    kind: 'bugfix',
    scheme: 'single',
    outcome: 'passed',
    verified: true,
    error: null,
    durationMs: 1_000,
    runs: 1,
    delegatedRuns: 0,
    measuredRuns: 0,
    usage: null,
    members: [],
    answeredPrompts: 0,
    verification: '',
    ...overrides,
  }
}

describe('evaluation tasks', () => {
  it('offers ten to twenty uniquely named tasks covering every kind', async () => {
    const tasks = await loadTasks()
    expect(tasks.length).toBeGreaterThanOrEqual(10)
    expect(tasks.length).toBeLessThanOrEqual(20)
    expect(new Set(tasks.map((entry) => entry.id)).size).toBe(tasks.length)
    for (const kind of TASK_KINDS)
      expect(tasks.filter((entry) => entry.kind === kind).length).toBeGreaterThanOrEqual(2)
    await expect(loadTasks(['missing-task'])).rejects.toThrow('Unknown task: missing-task')
  })

  it('every fixture passes its own tests, fails the hidden tests untouched and passes them with the reference solution', async () => {
    const check = async (entry: EvalTask): Promise<string[]> => {
      const problems: string[] = []
      const workspace = await prepareWorkspace(entry)
      try {
        const own = await runProjectTests(workspace.project)
        if (!own.passed) problems.push(`${entry.id}: its own tests fail\n${own.output}`)
        const untouched = await verifyWorkspace(entry, workspace.project)
        if (untouched.passed) problems.push(`${entry.id}: already passes without any change`)
        await applySolution(entry, workspace.project)
        const solved = await verifyWorkspace(entry, workspace.project)
        if (!solved.passed) problems.push(`${entry.id}: the solution fails\n${solved.output}`)
        const regression = await runProjectTests(workspace.project)
        if (!regression.passed)
          problems.push(`${entry.id}: the solution breaks its own tests\n${regression.output}`)
      } finally {
        await removeWorkspace(workspace.root)
      }
      return problems
    }
    const tasks = await loadTasks()
    const problems: string[] = []
    for (let index = 0; index < tasks.length; index += 4)
      problems.push(...(await Promise.all(tasks.slice(index, index + 4).map(check))).flat())
    expect(problems).toEqual([])
  }, 300_000)
})

describe('evaluation driver', () => {
  it('runs a single Agent through the real controller and records its verdict and usage', async () => {
    const entry = await task('bug-pagination')
    let directory = ''
    const harness = new ScriptedHarness(async (context, _tools, callbacks, prompt) => {
      directory = context.directory
      expect(prompt).toContain('the pager says there are 2 pages')
      await applySolution(entry, context.directory)
      callbacks.event({ type: 'usage', usage: { inputTokens: 1_200, outputTokens: 80 } })
      callbacks.event({
        type: 'usage',
        usage: { inputTokens: 300, outputTokens: 20, costUsd: 0.01 },
      })
      callbacks.event({ type: 'message', id: 'answer', content: 'Fixed the page count.' })
    })
    const outcome = await runTask(entry, 'single', models, { harness })
    expect(outcome).toMatchObject({
      taskId: 'bug-pagination',
      kind: 'bugfix',
      scheme: 'single',
      outcome: 'passed',
      verified: true,
      error: null,
      runs: 1,
      delegatedRuns: 0,
      measuredRuns: 1,
      usage: { inputTokens: 1_500, outputTokens: 100, costUsd: 0.01 },
      answeredPrompts: 0,
    })
    expect(outcome.members.map((member) => member.memberId)).toEqual(['coordinator'])
    // The Agent worked in a temporary copy outside this checkout, removed afterwards.
    expect(directory).not.toContain(process.cwd())
    await expect(access(directory)).rejects.toThrow()
    const coordinator = harness.calls[0]!.context.member
    expect(coordinator.tools?.disabled).toEqual([
      'app/create_agent',
      'app/add_agent_from_library',
      'app/propose_agent_template',
      'app/call_agent',
      'app/team_meeting',
    ])
  }, 120_000)

  it('records delegated work per member and gives a cross-model Reviewer its own model', async () => {
    const entry = await task('investigate-invoice-cents')
    const harness = new ScriptedHarness(async (context, tools, callbacks) => {
      const usage = (inputTokens: number) =>
        callbacks.event({ type: 'usage', usage: { inputTokens, outputTokens: 10 } })
      if (context.member.id === context.project.team.coordinatorId) {
        usage(100)
        await call(tools, 'call_agent', {
          memberId: 'implementer',
          instruction: 'Fix the cent conversion and run the tests.',
        })
        await call(tools, 'call_agent', {
          memberId: 'reviewer',
          instruction: 'Review the actual change.',
          readOnly: true,
        })
        callbacks.event({ type: 'message', id: 'answer', content: 'Fixed and reviewed.' })
      } else if (context.member.id === 'implementer') {
        await applySolution(entry, context.directory)
        usage(2_000)
        callbacks.event({ type: 'message', id: 'done', content: 'Rounded to the nearest cent.' })
      } else {
        expect(context.readOnly).toBe(true)
        usage(700)
        callbacks.event({ type: 'message', id: 'review', content: 'No findings.' })
      }
    })
    const outcome = await runTask(entry, 'cross-review', models, { harness })
    expect(outcome).toMatchObject({
      scheme: 'cross-review',
      outcome: 'passed',
      runs: 3,
      delegatedRuns: 2,
      measuredRuns: 3,
      usage: { inputTokens: 2_800, outputTokens: 30 },
    })
    expect(
      outcome.members.map((member) => [member.memberId, member.runs, member.usage?.inputTokens]),
    ).toEqual([
      ['coordinator', 1, 100],
      ['implementer', 1, 2_000],
      ['reviewer', 1, 700],
    ])
    const settings = harness.calls.map(({ context }) => [
      context.member.id,
      effectiveProvider(context.project.team, context.member).type,
      effectiveModel(context.project.team, context.member),
    ])
    expect(settings).toEqual([
      ['coordinator', 'codex', 'primary-model'],
      ['implementer', 'codex', 'primary-model'],
      ['reviewer', 'claude-code', 'review-model'],
    ])
    expect(harness.calls[0]!.context.member.prompt).toContain('Evaluation team')
  }, 120_000)

  it('reports unchanged work as failed, a broken run as an error, and answers questions unattended', async () => {
    const entry = await task('bug-retry')
    const idle = new ScriptedHarness(async (_context, _tools, callbacks) => {
      const reply = await callbacks.ask({
        title: 'Which approach?',
        detail: 'Choose how to proceed.',
        choices: ['Minimal fix', 'Rewrite'],
        allowFreeform: false,
      })
      const free = await callbacks.ask({
        title: 'Anything else?',
        detail: 'Describe further constraints.',
        allowFreeform: true,
      })
      callbacks.event({
        type: 'message',
        id: 'answer',
        content: `${reply.answer} / ${free.approved}`,
      })
    })
    const unchanged = await runTask(entry, 'single', models, { harness: idle })
    expect(unchanged).toMatchObject({
      outcome: 'failed',
      verified: false,
      error: null,
      answeredPrompts: 2,
      usage: null,
      measuredRuns: 0,
    })
    expect(unchanged.verification).toContain('retries an operation whose promise rejects')

    const broken = new ScriptedHarness(async (context) => {
      await applySolution(entry, context.directory)
      throw new Error('The provider rejected the request.')
    })
    const failed = await runTask(entry, 'team', models, { harness: broken })
    expect(failed).toMatchObject({ outcome: 'error', verified: true, runs: 1 })
    expect(failed.error).toContain('The provider rejected the request.')
  }, 120_000)

  it('stops a discussion that exceeds its time limit', async () => {
    const entry = await task('bug-pagination')
    const harness = new ScriptedHarness(
      (_context, _tools, callbacks) =>
        new Promise<void>((resolve) => {
          callbacks.signal!.addEventListener('abort', () => resolve(), { once: true })
        }),
    )
    const lines: string[] = []
    const outcome = await runTask(entry, 'single', models, {
      harness,
      timeoutMs: 300,
      log: (line) => lines.push(line),
    })
    expect(outcome).toMatchObject({ outcome: 'timeout', verified: false })
    expect(outcome.durationMs).toBeGreaterThanOrEqual(300)
    expect(lines).toEqual(['single / bug-pagination: time limit reached, stopping the discussion'])
  }, 120_000)
})

describe('evaluation schemes', () => {
  it('builds valid teams and refuses a cross-review without a different reviewer model', () => {
    expect(schemeTeam('single', models).members.map((member) => member.id)).toEqual(['coordinator'])
    const team = schemeTeam('team', models)
    expect(team.members.map((member) => member.id)).toEqual([
      'coordinator',
      'implementer',
      'reviewer',
    ])
    expect(team.defaults).toMatchObject({ provider: { type: 'codex' }, model: 'primary-model' })
    expect(team.members.every((member) => !member.provider)).toBe(true)
    expect(() => schemeTeam('cross-review', { primary: models.primary })).toThrow(
      'cross-review needs a reviewer model',
    )
    expect(() =>
      schemeTeam('cross-review', { primary: models.primary, reviewer: models.primary }),
    ).toThrow('cross-review needs a reviewer model')
  })
})

describe('evaluation report', () => {
  it('summarizes success rate and medians per scheme, counting only measured results', () => {
    expect(median([])).toBeNull()
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    const results = [
      result({
        durationMs: 10_000,
        usage: { inputTokens: 1_000, outputTokens: 100, costUsd: 0.1 },
      }),
      result({ taskId: 'b', outcome: 'failed', verified: false, durationMs: 30_000 }),
      result({
        taskId: 'c',
        outcome: 'error',
        verified: false,
        error: 'HTTP 403\nForbidden',
        durationMs: 20_000,
        usage: { inputTokens: 3_000, outputTokens: 300 },
      }),
      result({
        scheme: 'team',
        runs: 3,
        delegatedRuns: 2,
        outcome: 'timeout',
        verified: false,
        durationMs: 60_000,
      }),
    ]
    expect(summarize(results)).toEqual([
      {
        scheme: 'single',
        tasks: 3,
        passed: 1,
        successRate: 1 / 3,
        errors: 1,
        timeouts: 0,
        medianDurationMs: 20_000,
        medianRuns: 1,
        measured: 2,
        medianInputTokens: 2_000,
        medianOutputTokens: 200,
        priced: 1,
        medianCostUsd: 0.1,
      },
      {
        scheme: 'team',
        tasks: 1,
        passed: 0,
        successRate: 0,
        errors: 0,
        timeouts: 1,
        medianDurationMs: 60_000,
        medianRuns: 3,
        measured: 0,
        medianInputTokens: null,
        medianOutputTokens: null,
        priced: 0,
        medianCostUsd: null,
      },
    ])
    const text = renderSummary(results)
    expect(text).toMatch(/single\s+1\/3\s+33%\s+1\s+0\s+20s\s+1\s+2\.0k\s+200\s+\$0\.10\s+2\/3/)
    expect(text).toMatch(/team\s+0\/1\s+0%\s+0\s+1\s+1m 0s\s+3\s+–\s+–\s+–\s+0\/1/)
    expect(text).toContain('single / c: error (HTTP 403 Forbidden)')
    expect(text).toContain('team / task: timeout')
    expect(text).not.toContain('single / task:')
  })
})

describe('evaluation options', () => {
  it('reads accounts, schemes, tasks and limits from the command line', () => {
    expect(parseOptions(['--provider', 'copilot'])).toEqual({
      help: false,
      list: false,
      keep: false,
      primary: { provider: 'copilot', model: null },
      reviewer: null,
      schemes: ['single', 'team'],
      tasks: [],
      timeoutMs: 15 * 60_000,
      out: null,
    })
    expect(
      parseOptions([
        '--provider=codex',
        '--model',
        'model-a',
        '--review-provider',
        'claude-code',
        '--review-model=model-b',
        '--task',
        'bug-retry, bug-pagination,bug-retry',
        '--timeout-minutes',
        '2.5',
        '--out',
        'results.json',
        '--keep',
      ]),
    ).toMatchObject({
      keep: true,
      primary: { provider: 'codex', model: 'model-a' },
      reviewer: { provider: 'claude-code', model: 'model-b' },
      schemes: ['single', 'team', 'cross-review'],
      tasks: ['bug-retry', 'bug-pagination'],
      timeoutMs: 150_000,
      out: 'results.json',
    })
    // A different model of the same account is also a cross-model review.
    expect(
      parseOptions([
        '--provider',
        'codex',
        '--model',
        'a',
        '--review-model',
        'b',
        '--scheme',
        'cross-review',
      ]),
    ).toMatchObject({ reviewer: { provider: 'codex', model: 'b' }, schemes: ['cross-review'] })
    expect(parseOptions(['--list'])).toMatchObject({ list: true, primary: null })
    expect(parseOptions(['--help'])).toMatchObject({ help: true })
  })

  it('rejects incomplete or contradictory input with a reason', () => {
    for (const [argv, reason] of [
      [[], '--provider is required'],
      [['--provider', 'openai'], '--provider must be one of'],
      [['--provider', 'codex'], '--model is required for codex'],
      [['--provider', 'copilot', '--review-provider', 'gemini'], '--review-model is required'],
      [['--provider', 'copilot', '--scheme', 'cross-review'], 'cross-review needs'],
      [['--provider', 'copilot', '--scheme', 'pair'], 'Unknown scheme: pair'],
      [['--provider', 'codex', '--model', 'a', '--review-model', 'a'], 'must differ'],
      [['--provider', 'copilot', '--timeout-minutes', '0'], '--timeout-minutes'],
      [['--provider'], '--provider needs a value'],
      [['--provider', '--keep'], '--provider needs a value'],
      [['--fast'], 'Unknown option: --fast'],
      [['copilot'], 'Unexpected argument: copilot'],
    ] as const)
      expect(() => parseOptions(argv), argv.join(' ')).toThrow(reason)
  })
})
