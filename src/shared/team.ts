import type { TeamDefinition } from './contracts'
import { COORDINATOR_INITIAL_PROMPT } from './team-prompts'
import { COORDINATOR_ID, MEMBER_ROLE } from './team-values'

export function defaultTeam(): TeamDefinition {
  return {
    version: 1,
    defaults: { model: null, plugins: [] },
    plugins: [],
    members: [
      {
        id: COORDINATOR_ID,
        name: 'Coordinator',
        role: MEMBER_ROLE.coordinator,
        model: null,
        plugins: [],
        prompt: COORDINATOR_INITIAL_PROMPT,
      },
    ],
  }
}
