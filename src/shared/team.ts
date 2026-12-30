import type { TeamDefinition } from './contracts'
import { COORDINATOR_INITIAL_PROMPT } from './team-prompts'
import { COORDINATOR_ID } from './team-values'

export function defaultTeam(): TeamDefinition {
  return {
    version: 1,
    coordinatorId: COORDINATOR_ID,
    defaults: { model: null, plugins: [] },
    plugins: [],
    members: [
      {
        id: COORDINATOR_ID,
        name: 'Coordinator',
        model: null,
        plugins: [],
        prompt: COORDINATOR_INITIAL_PROMPT,
      },
    ],
  }
}
