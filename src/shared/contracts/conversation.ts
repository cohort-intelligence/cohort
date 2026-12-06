import { z } from 'zod'

import { ATTACHMENT_LIMITS, attachmentSchema } from '../attachments'

import {
  DISCUSSION_LIMITS,
  DISCUSSION_STATUS,
  DISCUSSION_TITLE_SOURCE,
  INPUT_SOURCE,
  MESSAGE_KIND,
  MESSAGE_ROLE,
  MESSAGE_STATUS,
} from '../conversation-values'

import { id, text } from './fields'

export const messageSchema = z.object({
  id,
  runId: id.optional(),
  queued: z.boolean().optional(),
  role: z.enum(MESSAGE_ROLE),
  memberId: id.nullable(),
  recipientId: id.optional(),
  inputSource: z.enum(INPUT_SOURCE).optional(),
  kind: z.enum(MESSAGE_KIND).optional(),
  skillInvocation: z
    .object({
      id,
      name: text.max(160),
    })
    .optional(),
  content: z.string(),
  attachments: z
    .array(attachmentSchema)
    .max(ATTACHMENT_LIMITS.count * 2)
    .optional(),
  createdAt: z.number(),
  sequence: z.number().int().nonnegative().optional(),
  status: z.enum(MESSAGE_STATUS),
})

export type Message = z.infer<typeof messageSchema>

export const discussionSchema = z.object({
  id,
  projectId: id,
  title: text.max(DISCUSSION_LIMITS.title),
  titleSource: z.enum(DISCUSSION_TITLE_SOURCE).default(DISCUSSION_TITLE_SOURCE.user),
  memberId: id,
  createdAt: z.number(),
  updatedAt: z.number(),
  archived: z.boolean(),
  contextFiles: z.array(z.string()),
  contextAttachments: z.array(attachmentSchema).max(ATTACHMENT_LIMITS.count).optional(),
  messages: z.array(messageSchema),
  status: z.enum(DISCUSSION_STATUS),
  error: z.string().nullable(),
})

export type Discussion = z.infer<typeof discussionSchema>

export const knowledgeSchema = z.object({
  id,
  projectId: id,
  discussionId: id.nullable(),
  content: text.max(DISCUSSION_LIMITS.knowledge),
  createdAt: z.number(),
  supersedes: id.nullable(),
})

export type SharedKnowledge = z.infer<typeof knowledgeSchema>
