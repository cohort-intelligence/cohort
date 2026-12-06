export const MESSAGE_ROLE = { user: 'user', assistant: 'assistant' } as const
export const MESSAGE_KIND = {
  text: 'text',
  reasoning: 'reasoning',
  compaction: 'compaction',
} as const
export const INPUT_SOURCE = { user: 'user', coordinator: 'coordinator' } as const
export const MESSAGE_STATUS = {
  complete: 'complete',
  streaming: 'streaming',
  interrupted: 'interrupted',
  error: 'error',
} as const
export const DISCUSSION_STATUS = { idle: 'idle', running: 'running', stopping: 'stopping' } as const
export const DISCUSSION_TITLE_SOURCE = {
  pending: 'pending',
  coordinator: 'coordinator',
  user: 'user',
} as const

export const DISCUSSION_LIMITS = {
  active: 200,
  title: 120,
  content: 32_000,
  contextFiles: 20,
  knowledge: 16_000,
} as const
