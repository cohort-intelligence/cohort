import { z } from 'zod'
import {
  agentCapabilityQuerySchema,
  addLibraryAgentSchema,
  createAgentSchema,
  updateAgentSchema,
} from '../../../shared/agent-setup'
import { TEAM_LIMITS } from '../../../shared/team-values'
import { CHECK_NAME } from '../../projects/check-executor'

export const diffParameters = z.object({ path: z.string().max(1_000).optional() }).strict()

export const checkParameters = z.object({ name: z.string().regex(CHECK_NAME) }).strict()

export const nameParameters = z.object({ title: z.string().trim().min(1).max(60) }).strict()

const reason = z.string().trim().min(1).max(2_000)

export const capabilityParameters = agentCapabilityQuerySchema

function batchParameters<T extends z.ZodType>(schema: T) {
  return z.strictObject({
    reason,
    agent: schema.optional(),
    agents: z
      .array(schema)
      .min(1)
      .max(TEAM_LIMITS.members - 1)
      .optional(),
  })
}
export const addAgentParameters = batchParameters(addLibraryAgentSchema)
export const createAgentParameters = batchParameters(createAgentSchema)
export const proposeAgentTemplateParameters = z.strictObject({
  memberId: z.string().min(1).max(160),
})

export const updateAgentParameters = z
  .object({
    reason,
    memberId: z.string().min(1).max(160),
    changes: updateAgentSchema,
  })
  .strict()

export const removeAgentParameters = z
  .object({
    reason,
    memberId: z.string().min(1).max(160).optional(),
    memberIds: z
      .array(z.string().min(1).max(160))
      .min(1)
      .max(TEAM_LIMITS.members - 1)
      .refine((ids) => new Set(ids).size === ids.length, 'Agent IDs must be unique.')
      .optional(),
  })
  .strict()

export const peerParameters = z.strictObject({
  memberId: z.string().min(1).max(160),
  question: z.string().trim().min(1).max(8_000),
})

export const escalationParameters = z
  .object({
    problem: z.string().trim().min(1).max(8_000),
    attempted: z.array(z.string().trim().min(1).max(2_000)).max(10),
    currentState: z.string().trim().min(1).max(8_000),
  })
  .strict()

export const callParameters = z
  .object({
    memberId: z.string().min(1).max(160),
    instruction: z.string().trim().min(1).max(12_000),
    readOnly: z.boolean().default(false),
  })
  .strict()

export const meetingParameters = z
  .object({
    memberIds: z
      .array(z.string().min(1).max(160))
      .min(1)
      .max(TEAM_LIMITS.members - 1),
    agenda: z.string().trim().min(1).max(8_000),
  })
  .strict()
