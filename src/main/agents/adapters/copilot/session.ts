import { createHash } from 'node:crypto'
import type { MCPServerConfig, ProviderConfig, SessionConfig } from '@github/copilot-sdk'
import type { AgentRequest } from '../../runtime/interfaces/runtime'
import type { ResolvedPlugins } from '../../runtime/plugins'
import { copilotCallbacks } from './hooks'
import type { CopilotSessionHolder } from './state'
import { copilotTools, CONTROL_NATIVE_TOOLS, READ_NATIVE_TOOLS, WRITE_NATIVE_TOOLS } from './tools'
import { copilotProvider } from './provider'

export function sessionFingerprint(
  request: AgentRequest,
  plugins: ResolvedPlugins,
  provider = copilotProvider(request.agent.provider, request.agent.apiKey),
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.directory,
        request.agent,
        provider,
        request.sessionContext,
        request.discoverProjectInstructions === true,
        request.systemPrompt,
        request.access,
        plugins,
        request.tools.map(({ handler: _handler, ...definition }) => definition),
      ]),
    )
    .digest('hex')
}

export function copilotSessionConfig(
  holder: CopilotSessionHolder,
  plugins: ResolvedPlugins,
  provider: ProviderConfig | undefined = copilotProvider(
    holder.run!.request.agent.provider,
    holder.run!.request.agent.apiKey,
  ),
): SessionConfig {
  const { request } = holder.run!
  const mcpServers: Record<string, MCPServerConfig> = plugins.mcpServers
  return {
    clientName: 'Cohort Desktop',
    model: request.agent.model ?? undefined,
    provider,
    reasoningEffort: request.agent.reasoningEffort ?? undefined,
    contextTier: request.agent.contextTier === 'long' ? 'long_context' : undefined,
    reasoningSummary: provider ? undefined : 'detailed',
    workingDirectory: request.directory,
    availableTools: [
      ...[...(request.access.managedTools ? CONTROL_NATIVE_TOOLS : READ_NATIVE_TOOLS)].map(
        (name) => `builtin:${name}`,
      ),
      ...request.access.allowedHostTools.map((name) => `custom:${name}`),
      ...(!request.access.managedTools && !request.access.readOnly
        ? WRITE_NATIVE_TOOLS.map((name) => `builtin:${name}`)
        : []),
      ...(!request.access.managedTools && !request.access.readOnly && Object.keys(mcpServers).length
        ? ['mcp:*']
        : []),
    ],
    enableConfigDiscovery: false,
    skipCustomInstructions: request.discoverProjectInstructions !== true,
    enableExperimentalMode: false,
    includedBuiltinSkills: [],
    streaming: true,
    includeSubAgentStreamingEvents: false,
    skillDirectories: plugins.skillDirectories,
    mcpServers,
    mcpOAuthTokenStorage: 'in-memory',
    tools: copilotTools(holder),
    systemMessage: { content: request.systemPrompt },
    ...copilotCallbacks(holder),
  }
}
