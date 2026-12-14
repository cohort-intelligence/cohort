import { BRAND } from './brand'
import type { Project, TeamDefinition } from './contracts'
import { defaultTeam } from './team'
import { COORDINATOR_ID, MEMBER_ROLE } from './team-values'
import { BUILTIN_PROVIDERS, defaultToolSettings } from './tool-settings'

export const PERSONAL_SPACE_ID = 'personal'

export function isPersonal(project: Pick<Project, 'id'> | undefined): boolean {
  return project?.id === PERSONAL_SPACE_ID
}

export function workspaceContexts<T extends { projects: Project[]; personal?: Project }>(
  state: T,
): Project[] {
  return state.personal ? [...state.projects, state.personal] : state.projects
}

export function normalizePersonalTeam(team: TeamDefinition): TeamDefinition {
  const tools = team.tools ?? defaultToolSettings()
  return {
    ...team,
    tools: { ...tools, builtins: [...BUILTIN_PROVIDERS] },
  }
}

export function personalTeam(): TeamDefinition {
  const team = defaultTeam()
  team.tools = defaultToolSettings()
  team.members = [
    {
      ...team.members[0]!,
      name: BRAND.displayName,
      prompt: `You are ${BRAND.displayName}, a helpful assistant in Instant. Answer clearly and concisely. No project repository is open, so use this conversation, attached images/files, your isolated session scratch directory, and any enabled Skills, MCP integrations or authorized tools. Ask the user to open a project when working on a local Git repository is needed.`,
    },
  ]
  return team
}

export function validatePersonalTeam(team: TeamDefinition): void {
  const member = team.members[0]
  if (
    team.members.length !== 1 ||
    member?.id !== COORDINATOR_ID ||
    member.role !== MEMBER_ROLE.coordinator
  )
    throw new Error('Instant chats have one assistant and cannot use multi-Agent Teams.')
}

export function personalProject(directory: string): Project {
  return {
    id: PERSONAL_SPACE_ID,
    path: directory,
    name: 'Instant',
    branch: null,
    team: personalTeam(),
    files: [],
    changes: [],
    scripts: {},
    codeState: null,
    scanError: null,
    lastOpenedAt: 0,
  }
}
