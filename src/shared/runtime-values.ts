export const CONNECTION_STATUS = {
  disconnected: 'disconnected',
  connecting: 'connecting',
  ready: 'ready',
  error: 'error',
} as const
export const AGENT_RUN_OWNER = { user: 'user', coordinator: 'coordinator' } as const
export const AGENT_RUN_PHASE = {
  discussion: 'discussion',
  delegation: 'delegation',
  meeting: 'meeting',
  recovery: 'recovery',
} as const
export const ACTIVITY_STATUS = {
  running: 'running',
  complete: 'complete',
  failed: 'failed',
  denied: 'denied',
} as const
export const ACTIVITY_KIND = { tool: 'tool', approval: 'approval' } as const
export const APPROVAL_KIND = { permission: 'permission', question: 'question' } as const
export const SESSION_REASONING_EFFORT = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
} as const
export const MODEL_REASONING_EFFORT = {
  none: 'none',
  ...SESSION_REASONING_EFFORT,
} as const
