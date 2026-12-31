import { createHash } from 'node:crypto'
import type { Project, TeamMember } from '../../../shared/contracts'
import { MESSAGE_KIND } from '../../../shared/conversation-values'
import { HOST_TOOL } from '../../../shared/host-tool-names'
import { AGENT_RUN_PHASE } from '../../../shared/runtime-values'
import { READ_ONLY_GUIDANCE_TOOLS, READ_ONLY_HOST_TOOLS } from '../../approvals/permissions'
import type { HarnessTools, RunContext } from '../interfaces/invocation'
import type { AgentConnection, AgentRequest } from '../runtime/interfaces/runtime'
import { validateAgentModel } from '../runtime/model-configuration'
import { historyPrompt, inputPrompt, systemPrompt } from './prompts'
import {
  effectiveAgentTools,
  effectiveModel,
  effectivePluginIds,
  effectiveProvider,
} from '../../../shared/agent-settings'
import { providerDefinition } from '../../../shared/provider-runtime'
import type { ProviderProfile } from '../../../shared/provider-profiles'
import { isPersonal, normalizePersonalTeam } from '../../../shared/personal'

function authorizedHostTool(context: RunContext, name: string): boolean {
  if (isPersonal(context.project)) return false
  if (context.coordination) return READ_ONLY_GUIDANCE_TOOLS.includes(name)
  if (name === HOST_TOOL.askPeer)
    return (
      context.member.id !== context.project.team.coordinatorId &&
      (context.purpose === AGENT_RUN_PHASE.discussion ||
        context.purpose === AGENT_RUN_PHASE.delegation)
    )
  if (
    [
      HOST_TOOL.callAgent,
      HOST_TOOL.teamMeeting,
      HOST_TOOL.listAgentCapabilities,
      HOST_TOOL.createAgent,
      HOST_TOOL.addAgentFromLibrary,
      HOST_TOOL.proposeAgentTemplate,
      HOST_TOOL.updateAgent,
      HOST_TOOL.removeAgent,
      HOST_TOOL.proposePluginSetup,
    ].some((tool) => tool === name)
  )
    return (
      context.member.id === context.project.team.coordinatorId &&
      (context.purpose ?? AGENT_RUN_PHASE.discussion) === AGENT_RUN_PHASE.discussion
    )
  return true
}

export function createAgentRequest(
  context: RunContext,
  prompt: string,
  tools: HarnessTools,
): AgentRequest {
  const assigned = effectivePluginIds(context.project.team, context.member)
  const plugins = context.project.team.plugins.filter(
    (plugin) => plugin.enabled && assigned.has(plugin.id),
  )
  const allowedHostTools = tools
    .filter(
      (tool) =>
        authorizedHostTool(context, tool.name) &&
        (!context.readOnly || READ_ONLY_HOST_TOOLS.includes(tool.name)),
    )
    .map((tool) => tool.name)
  const effectiveTeam = isPersonal(context.project)
    ? normalizePersonalTeam(context.project.team)
    : context.project.team
  const tooling = effectiveAgentTools(effectiveTeam, context.member)
  const settings = tooling.settings
  const compactionId =
    context.history.find((item) => item.kind === MESSAGE_KIND.compaction)?.id ?? null
  return {
    key: context.key,
    agent: {
      id: context.member.id,
      concurrencyKey: JSON.stringify([context.project.id, context.member.id]),
      model: effectiveModel(context.project.team, context.member),
      provider: effectiveProvider(context.project.team, context.member),
      reasoningEffort: context.member.reasoningEffort,
      contextTier: context.member.contextTier,
    },
    directory: context.directory,
    discoverProjectInstructions: !context.compaction && !isPersonal(context.project),
    systemPrompt: systemPrompt(context),
    prompt: inputPrompt(context, prompt),
    history: historyPrompt(context),
    sessionContext: createHash('sha256')
      .update(
        JSON.stringify([
          context.project.id,
          context.project.name,
          context.member,
          context.project.team.defaults,
          context.project.team.plugins,
          context.coordination,
          context.purpose,
          Boolean(context.compaction),
          compactionId,
        ]),
      )
      .digest('hex'),
    plugins: context.compaction
      ? []
      : context.readOnly
        ? plugins.filter((plugin) => plugin.type === 'skill')
        : plugins,
    tools: context.compaction || isPersonal(context.project) ? [] : tools,
    access: {
      readOnly: context.compaction ? true : context.readOnly,
      scope: [],
      allowedHostTools: context.compaction ? [] : allowedHostTools,
    },
    attachments: context.compaction ? [] : context.attachments,
    historyAttachments: context.compaction ? [] : context.historyAttachments,
    tooling: {
      sessionId: context.sessionId ?? context.key,
      projectId: context.project.id,
      settings,
      disabled: tooling.disabled,
      enabled: !context.compaction,
    },
  }
}

export function validateModelConfiguration(
  member: TeamMember,
  project: Project,
  models: AgentConnection['models'],
  providers: ProviderProfile[] = [],
): void {
  const provider = providerDefinition(effectiveProvider(project.team, member), providers)
  try {
    validateAgentModel(
      {
        provider,
        model: effectiveModel(project.team, member),
        reasoningEffort: member.reasoningEffort,
        contextTier: member.contextTier,
      },
      models,
    )
  } catch (error) {
    if (error instanceof Error) throw new Error(`${member.name}: ${error.message}`)
    throw error
  }
}
