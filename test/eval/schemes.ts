import { HOST_TOOL } from '../../src/shared/host-tool-names'
import {
  NATIVE_MODEL_PROVIDER,
  type NativeModelProviderKind,
} from '../../src/shared/model-provider'
import { defaultTeam } from '../../src/shared/team'
import { teamSchema, type TeamDefinition } from '../../src/shared/team-model'

export const SCHEMES = ['single', 'team', 'cross-review'] as const
export type Scheme = (typeof SCHEMES)[number]

/** A signed-in native account and, optionally, one model from its catalogue. */
export interface ModelChoice {
  provider: NativeModelProviderKind
  /** `null` uses the account's default model. */
  model: string | null
}

export interface SchemeModels {
  primary: ModelChoice
  /** Required by `cross-review`: the model that reviews the primary model's work. */
  reviewer?: ModelChoice
}

export const NATIVE_PROVIDERS = Object.values(NATIVE_MODEL_PROVIDER)

const COLLABORATION =
  '\n\nEvaluation team: delegate the implementation to the Implementer with ' +
  `${HOST_TOOL.callAgent}, then have the Reviewer independently review the actual change ` +
  'and run the tests before you answer. Send review findings back to the Implementer until ' +
  'they are resolved. Do not add or change team members.'

const members = {
  implementer: {
    id: 'implementer',
    name: 'Implementer',
    prompt:
      'Implement the focused assignment in the selected workspace. Run the project tests and report what actually changed.',
    model: null,
    plugins: [],
  },
  reviewer: {
    id: 'reviewer',
    name: 'Reviewer',
    prompt:
      'Independently review the actual diff against the request. Run the project tests, look for missed cases and regressions, and report concrete findings.',
    model: null,
    plugins: [],
  },
}

function sameChoice(first: ModelChoice, second: ModelChoice): boolean {
  return first.provider === second.provider && first.model === second.model
}

/**
 * The team for one scheme:
 * - `single`: the Coordinator alone, without the tools that build or call a team.
 * - `team`: Coordinator, Implementer and Reviewer on the same model.
 * - `cross-review`: the same team, with the Reviewer on a different model.
 */
export function schemeTeam(scheme: Scheme, models: SchemeModels): TeamDefinition {
  const team = defaultTeam()
  team.defaults = {
    provider: { type: models.primary.provider },
    model: models.primary.model,
    plugins: [],
  }
  const coordinator = team.members[0]!
  if (scheme === 'single') {
    coordinator.tools = {
      disabled: [
        HOST_TOOL.createAgent,
        HOST_TOOL.addAgentFromLibrary,
        HOST_TOOL.proposeAgentTemplate,
        HOST_TOOL.callAgent,
        HOST_TOOL.teamMeeting,
      ].map((name) => `app/${name}`),
    }
    return teamSchema.parse(team)
  }
  coordinator.prompt += COLLABORATION
  if (scheme === 'team') {
    team.members.push(members.implementer, members.reviewer)
    return teamSchema.parse(team)
  }
  const reviewer = models.reviewer
  if (!reviewer || sameChoice(reviewer, models.primary))
    throw new Error('cross-review needs a reviewer model that differs from the primary model.')
  team.members.push(members.implementer, {
    ...members.reviewer,
    settingsMode: 'explicit',
    provider: { type: reviewer.provider },
    model: reviewer.model,
  })
  return teamSchema.parse(team)
}

/** The models a scheme uses, for account checks before any task starts. */
export function schemeChoices(scheme: Scheme, models: SchemeModels): ModelChoice[] {
  return scheme === 'cross-review' && models.reviewer
    ? [models.primary, models.reviewer]
    : [models.primary]
}
