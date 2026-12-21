export const COORDINATOR_ID = 'coordinator'

export const MEMBER_ROLE = {
  coordinator: 'coordinator',
  specialist: 'specialist',
  implementer: 'implementer',
  reviewer: 'reviewer',
} as const

export const HARNESS_KIND = {
  copilot: 'copilot',
  claudeCode: 'claude-code',
  codex: 'codex',
  gemini: 'gemini',
  cursor: 'cursor',
} as const
export type HarnessKind = (typeof HARNESS_KIND)[keyof typeof HARNESS_KIND]
export const PLUGIN_TYPE = { skill: 'skill', mcp: 'mcp' } as const
export const MCP_TRANSPORT = { stdio: 'stdio', http: 'http' } as const

export const TEAM_LIMITS = {
  members: 8,
  memberName: 80,
  pluginName: 80,
  prompt: 16_000,
} as const
