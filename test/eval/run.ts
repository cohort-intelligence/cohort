import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { WorkspaceController } from '../../src/main/workspace/workspace-controller'
import { summarizeError } from '../../src/shared/error-summary'
import { formatDuration } from '../../src/shared/usage'
import { runTask } from './driver'
import { parseOptions, USAGE, type EvalOptions } from './options'
import { renderSummary, summarize, type TaskResult } from './report'
import { schemeChoices, type ModelChoice, type SchemeModels } from './schemes'
import { loadTasks } from './tasks'
import { removeWorkspace } from './workspace'

function label(choice: ModelChoice): string {
  return `${choice.provider}${choice.model ? ` / ${choice.model}` : ' / default model'}`
}

/** One readable line for the console; the result file keeps the original text. */
function brief(error: string): string {
  return summarizeError(error).summary.replace(/\s+/g, ' ').trim()
}

/** Checks each account once, so a missing sign-in is one clear message rather than many failed tasks. */
async function checkAccounts(choices: ModelChoice[]): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cohort-eval-accounts-'))
  const controller = new WorkspaceController(join(root, 'data'))
  const problems: string[] = []
  try {
    await controller.initialize()
    for (const choice of choices) {
      try {
        const snapshot = await controller.listProviderModels({ type: choice.provider })
        const account = snapshot.modelConnections?.find((entry) => entry.id === choice.provider)
        if (!account?.authenticated || account.status !== 'ready') {
          problems.push(
            `${choice.provider}: not signed in. ` +
              (account?.error ? `${brief(account.error)} ` : '') +
              'Sign in under Global Providers in Cohort, then retry.',
          )
        } else if (account.modelsError) {
          // Signed in, but the account cannot list models, so it cannot run them either.
          problems.push(
            `${choice.provider}: signed in but not usable. ${brief(account.modelsError)}`,
          )
        } else if (
          choice.model &&
          account.models.length &&
          !account.models.some((model) => model.id === choice.model)
        ) {
          problems.push(
            `${choice.provider}: model ${choice.model} is not in the account's catalogue. Available: ` +
              account.models.map((model) => model.id).join(', '),
          )
        }
      } catch (error) {
        problems.push(
          `${choice.provider}: ${brief(error instanceof Error ? error.message : String(error))}`,
        )
      }
    }
  } finally {
    await controller.shutdown()
    await removeWorkspace(root).catch(() => {})
  }
  return problems
}

async function main(options: EvalOptions): Promise<number> {
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  const tasks = await loadTasks(options.tasks)
  if (options.list) {
    for (const task of tasks)
      console.log(`${task.id.padEnd(30)} ${task.kind.padEnd(14)} ${task.title}`)
    return 0
  }
  const models: SchemeModels = {
    primary: options.primary!,
    reviewer: options.reviewer ?? undefined,
  }
  const choices = [
    ...new Map(
      options.schemes
        .flatMap((scheme) => schemeChoices(scheme, models))
        .map((choice) => [JSON.stringify(choice), choice]),
    ).values(),
  ]
  console.log(`Models: ${choices.map(label).join('; ')}`)
  console.log(`Schemes: ${options.schemes.join(', ')}; tasks: ${tasks.length}`)
  console.log(
    'Agents work in temporary copies of synthetic projects with every enabled tool allowed.',
  )
  const problems = await checkAccounts(choices)
  if (problems.length) {
    console.error(
      ['Cannot start the evaluation:', ...problems.map((line) => `  ${line}`)].join('\n'),
    )
    return 2
  }

  const startedAt = new Date()
  const results: TaskResult[] = []
  for (const scheme of options.schemes)
    for (const task of tasks) {
      const result = await runTask(task, scheme, models, {
        timeoutMs: options.timeoutMs,
        keep: options.keep,
        log: (line) => console.log(line),
      })
      results.push(result)
      console.log(
        `${scheme} / ${task.id}: ${result.outcome} in ${formatDuration(result.durationMs)}, ` +
          `${result.runs} run${result.runs === 1 ? '' : 's'}` +
          (result.error ? ` (${brief(result.error)})` : ''),
      )
    }

  const out = options.out
    ? resolve(options.out)
    : join(
        await mkdtemp(join(tmpdir(), 'cohort-eval-results-')),
        `eval-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`,
      )
  await mkdir(dirname(out), { recursive: true })
  await writeFile(
    out,
    `${JSON.stringify(
      {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        node: process.version,
        platform: process.platform,
        models,
        schemes: options.schemes,
        timeoutMs: options.timeoutMs,
        summary: summarize(results),
        results,
      },
      null,
      2,
    )}\n`,
  )
  console.log(`\n${renderSummary(results)}\n\nResults: ${out}`)
  return 0
}

let options: EvalOptions | undefined
try {
  options = parseOptions(process.argv.slice(2))
} catch (error) {
  console.error(`${error instanceof Error ? error.message : error}\n\n${USAGE}`)
  process.exitCode = 1
}
if (options) process.exitCode = await main(options)
