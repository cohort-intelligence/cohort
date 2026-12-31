import { z } from 'zod'

import {
  ACTIVITY_KIND,
  ACTIVITY_STATUS,
  AGENT_RUN_OWNER,
  AGENT_RUN_PHASE,
  APPROVAL_KIND,
  CONNECTION_STATUS,
} from '../runtime-values'

import { CHECK_STATUS, EXECUTION_STATUS } from '../execution-values'

import {
  toolApprovalRequestSchema,
  toolAuthorizationSourceSchema,
  type ToolGrantScope,
  type ToolAuthorizationSource,
} from '../tool-settings'

import { modelReasoningEffortSchema } from '../team-model'
import { MODEL_API, modelProviderSchema, providerModelIdSchema } from '../model-provider'
import { agentCreationSchema, agentUpdateSchema } from '../agent-setup'

import { id, text } from './fields'

import { codeStateSchema, sourceWorkspaceSchema } from './project'
import {
  conversationPluginSetupSchema,
  mcpIssueSchema,
  pluginChoicesSchema,
} from '../conversation-plugins'

export const checkSchema = z.object({
  id,
  projectId: id,
  discussionId: id,
  runId: id,
  memberId: id,
  workspace: sourceWorkspaceSchema,
  name: text,
  command: text,
  status: z.enum(CHECK_STATUS),
  output: z.string(),
  exitCode: z.number().nullable(),
  codeState: codeStateSchema,
  completedAt: z.number().nullable(),
})

export type CheckRecord = z.infer<typeof checkSchema>

const tokenCount = z.number().int().nonnegative()

/**
 * What a provider reported for one invocation. `inputTokens` is the whole
 * prompt including `cachedInputTokens`; `reasoningTokens` is part of
 * `outputTokens`. `costUsd` is present only when the provider reports one.
 */
export const executionUsageSchema = z.object({
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  cachedInputTokens: tokenCount.optional(),
  reasoningTokens: tokenCount.optional(),
  costUsd: z.number().nonnegative().optional(),
})

export type ExecutionUsage = z.infer<typeof executionUsageSchema>

export const executionSchema = z.object({
  id,
  projectId: id,
  discussionId: id,
  operationId: id,
  parentRunId: id.nullable(),
  memberId: id,
  provider: modelProviderSchema.optional(),
  owner: z.enum(AGENT_RUN_OWNER),
  phase: z.enum(AGENT_RUN_PHASE),
  readOnly: z.boolean(),
  workspace: sourceWorkspaceSchema.optional(),
  status: z.enum(EXECUTION_STATUS),
  startedAt: z.number(),
  completedAt: z.number().nullable(),
  inputMessageId: id.nullable(),
  messageIds: z.array(z.string()),
  codeStateBefore: codeStateSchema.nullable(),
  codeStateAfter: codeStateSchema.nullable(),
  error: z.string().nullable(),
  usage: executionUsageSchema.optional(),
})

export type Execution = z.infer<typeof executionSchema>

export const activitySchema = z.object({
  id,
  projectId: id,
  discussionId: id,
  runId: id.nullable(),
  memberId: id,
  label: z.string(),
  detail: z.string(),
  toolArguments: z.string().optional(),
  toolResult: z.string().optional(),
  toolAuthorization: toolAuthorizationSourceSchema.optional(),
  templateMemberId: id.optional(),
  agentCreation: agentCreationSchema.optional(),
  agentUpdate: agentUpdateSchema.optional(),
  pluginSetup: conversationPluginSetupSchema.optional(),
  mcpIssue: mcpIssueSchema.optional(),
  pluginChoices: pluginChoicesSchema.optional(),
  kind: z.enum(ACTIVITY_KIND).optional(),
  status: z.enum(ACTIVITY_STATUS),
  createdAt: z.number(),
  completedAt: z.number().optional(),
  sequence: z.number().int().nonnegative().optional(),
})

export type Activity = z.infer<typeof activitySchema>

export const approvalSchema = z.object({
  id,
  projectId: id,
  discussionId: id,
  runId: id.nullable(),
  memberId: id,
  kind: z.enum(APPROVAL_KIND),
  title: text,
  detail: z.string(),
  approveLabel: z.string().trim().min(1).max(80).optional(),
  choices: z.array(z.string()),
  allowFreeform: z.boolean(),
  workspace: sourceWorkspaceSchema.optional(),
  tool: toolApprovalRequestSchema.optional(),
})

export type Approval = z.infer<typeof approvalSchema>

export interface ApprovalAnswer {
  approved: boolean
  answer: string
  scope?: ToolGrantScope
  source?: ToolAuthorizationSource
}

export const agentRunSchema = z.object({
  projectId: id,
  discussionId: id,
  runId: id.nullable(),
  memberId: id,
  owner: z.enum(AGENT_RUN_OWNER),
  phase: z.enum(AGENT_RUN_PHASE),
  startedAt: z.number().optional(),
  lastActivityAt: z.number().optional(),
  workspace: sourceWorkspaceSchema.optional(),
})

export type AgentRun = z.infer<typeof agentRunSchema>

export const agentModelSchema = z.object({
  id: providerModelIdSchema,
  name: z.string().min(1).max(512),
  aliases: z.array(providerModelIdSchema).max(20).optional(),
  isDefault: z.boolean().optional(),
  wireApis: z.array(z.enum(MODEL_API)).optional(),
  supportsReasoningEffort: z.boolean().optional(),
  contextWindows: z
    .object({
      defaultTokens: z.number().int().positive().optional(),
      longTokens: z.number().int().positive().optional(),
      longAliases: z.array(providerModelIdSchema).max(20).optional(),
    })
    .optional(),
  supportsVision: z.boolean().optional(),
  imageMediaTypes: z.array(z.string()).optional(),
  maxImages: z.number().int().nonnegative().optional(),
  maxImageBytes: z.number().int().nonnegative().optional(),
  supportedReasoningEfforts: z.array(modelReasoningEffortSchema).optional(),
  defaultReasoningEffort: modelReasoningEffortSchema.optional(),
})

export const connectionSchema = z.object({
  status: z.enum(CONNECTION_STATUS),
  authenticated: z.boolean(),
  error: z.string().nullable(),
  models: z.array(agentModelSchema).max(1000),
  modelsError: z.string().max(2048).nullable().optional(),
})
