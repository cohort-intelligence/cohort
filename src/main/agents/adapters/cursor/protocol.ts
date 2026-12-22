import { z } from 'zod'
import { agentModelSchema, executionUsageSchema } from '../../../../shared/contracts/runtime'
import type { SDKCustomTool } from '@cursor/sdk'

export type CursorTool = Pick<SDKCustomTool, 'description' | 'inputSchema'> & { name: string }
export type CursorToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError: boolean
}

export type CursorRequest =
  | { type: 'login' }
  | { type: 'catalogue'; apiKey?: string }
  | {
      type: 'run'
      apiKey?: string
      model: string
      prompt: string
      tools: CursorTool[]
      discoverProjectInstructions?: boolean
    }

export type DiscoveryResult =
  | { kind: 'missing' | 'directory' | 'file' }
  | { kind: 'entries'; paths: string[] }
  | { kind: 'content'; text: string }

export type CursorReply =
  | { type: 'result'; id: string; result: CursorToolResult }
  | { type: 'discovery-result'; id: string; result: DiscoveryResult }

export const cursorKey = z
  .string()
  .min(1)
  .max(28000)
  .regex(/^[\x21-\x7e]+$/)
export const cursorMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('discovery'),
    id: z.string().uuid(),
    operation: z.enum(['read', 'list', 'stat']),
    path: z.string().max(4096),
  }),
  z.object({ type: z.literal('login-url'), url: z.string().url().max(4096) }),
  z.object({ type: z.literal('login'), apiKey: cursorKey }),
  z.object({
    type: z.literal('catalogue'),
    models: agentModelSchema.array().max(1000),
    unavailable: z.boolean(),
  }),
  z.object({ type: z.literal('delta'), text: z.string().max(2_097_152), thinking: z.boolean() }),
  z.object({
    type: z.literal('call'),
    id: z.string().min(1).max(256),
    name: z.string().min(1).max(64),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal('done'),
    result: z.string().max(2_097_152),
    usage: executionUsageSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    reason: z.enum(['auth', 'quota', 'model', 'cancelled', 'run', 'network', 'setup']),
  }),
])
export type CursorMessage = z.infer<typeof cursorMessage>
export type CursorCall = Extract<CursorMessage, { type: 'call' }>
