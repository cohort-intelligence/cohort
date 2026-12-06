import { NATIVE_PROVIDERS, SCHEMES, type ModelChoice, type Scheme } from './schemes'

export const USAGE = `Usage: npm run eval -- --provider <account> [options]

Runs the evaluation tasks through real Agents and compares schemes.

  --provider <account>         Signed-in native account for every Agent:
                               ${NATIVE_PROVIDERS.join(', ')}
  --model <id>                 Model from that account's catalogue; optional only for copilot,
                               which then uses the account's default model
  --review-provider <account>  Account for the Reviewer in the cross-review scheme
  --review-model <id>          Model for the Reviewer in the cross-review scheme
  --scheme <names>             Comma-separated: ${SCHEMES.join(', ')}
                               (default: single,team, plus cross-review when a review model is given)
  --task <ids>                 Comma-separated task IDs (default: all)
  --timeout-minutes <n>        Time limit per task (default: 15)
  --out <file>                 Result file (default: a new file in the system temporary directory)
  --keep                       Keep each temporary project and its application data
  --list                       List the tasks and exit; needs no account
  --help                       Show this text`

export interface EvalOptions {
  help: boolean
  list: boolean
  keep: boolean
  primary: ModelChoice | null
  reviewer: ModelChoice | null
  schemes: Scheme[]
  tasks: string[]
  timeoutMs: number
  out: string | null
}

const VALUE_FLAGS = [
  'provider',
  'model',
  'review-provider',
  'review-model',
  'scheme',
  'task',
  'timeout-minutes',
  'out',
] as const
const SWITCHES = ['keep', 'list', 'help'] as const

function choice(
  value: string,
  model: string | undefined,
  flags: { provider: string; model: string },
): ModelChoice {
  const provider = NATIVE_PROVIDERS.find((entry) => entry === value)
  if (!provider)
    throw new Error(`--${flags.provider} must be one of: ${NATIVE_PROVIDERS.join(', ')}`)
  // Cohort itself requires an explicit model for every account except Copilot.
  if (!model && provider !== 'copilot')
    throw new Error(`--${flags.model} is required for ${provider}`)
  return { provider, model: model ?? null }
}

function list(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
}

/** Parses the command line. Throws an Error with a one-line reason for invalid input. */
export function parseOptions(argv: readonly string[]): EvalOptions {
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!
    if (!argument.startsWith('--')) throw new Error(`Unexpected argument: ${argument}`)
    const equals = argument.indexOf('=')
    const name = argument.slice(2, equals === -1 ? undefined : equals)
    if (SWITCHES.some((entry) => entry === name) && equals === -1) {
      switches.add(name)
      continue
    }
    if (!VALUE_FLAGS.some((entry) => entry === name)) throw new Error(`Unknown option: --${name}`)
    const value = equals === -1 ? argv[++index] : argument.slice(equals + 1)
    if (value === undefined || !value.trim() || (equals === -1 && value.startsWith('--')))
      throw new Error(`--${name} needs a value`)
    values.set(name, value.trim())
  }

  const help = switches.has('help')
  const listOnly = switches.has('list')
  const primaryProvider = values.get('provider')
  if (!primaryProvider && !help && !listOnly) throw new Error('--provider is required')
  if (values.has('model') && !primaryProvider) throw new Error('--model needs --provider')
  const primary = primaryProvider
    ? choice(primaryProvider, values.get('model'), { provider: 'provider', model: 'model' })
    : null

  const reviewProvider = values.get('review-provider')
  const reviewModel = values.get('review-model')
  const reviewer =
    primary && (reviewProvider || reviewModel)
      ? choice(reviewProvider ?? primary.provider, reviewModel, {
          provider: 'review-provider',
          model: 'review-model',
        })
      : null
  if (
    reviewer &&
    primary &&
    reviewer.provider === primary.provider &&
    reviewer.model === primary.model
  )
    throw new Error('The review model must differ from the primary model')

  const requested = list(values.get('scheme'))
  const unknown = requested.filter((name) => !SCHEMES.some((scheme) => scheme === name))
  if (unknown.length)
    throw new Error(`Unknown scheme: ${unknown.join(', ')}. Use: ${SCHEMES.join(', ')}`)
  const schemes = requested.length
    ? SCHEMES.filter((scheme) => requested.includes(scheme))
    : SCHEMES.filter((scheme) => scheme !== 'cross-review' || reviewer)
  if (schemes.includes('cross-review') && !reviewer && !help && !listOnly)
    throw new Error('cross-review needs --review-provider or --review-model')

  const minutes = Number(values.get('timeout-minutes') ?? 15)
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 240)
    throw new Error('--timeout-minutes must be a number between 0 and 240')

  return {
    help,
    list: listOnly,
    keep: switches.has('keep'),
    primary,
    reviewer,
    schemes,
    tasks: list(values.get('task')),
    timeoutMs: Math.round(minutes * 60_000),
    out: values.get('out') ?? null,
  }
}
