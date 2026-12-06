import type { AgentRequest } from '../../src/main/agents/runtime/interfaces/runtime'

export function agentRequest(overrides: Partial<AgentRequest> = {}): AgentRequest {
  return {
    key: 'conversation',
    agent: { id: 'agent', concurrencyKey: 'project:agent', model: 'model-1' },
    directory: '/workspace',
    systemPrompt: 'Inspect only the requested context.',
    prompt: 'Give a concise result.',
    history: '',
    sessionContext: 'source-v1',
    plugins: [],
    tools: [],
    access: { readOnly: true, scope: [], allowedHostTools: [] },
    ...overrides,
  }
}
