import { z } from 'zod'

export const MAX_GIT_REMOTES = 16
const refName = z.string().min(1).max(4096)
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const targetId = z.string().length(64)

export const gitRemoteBranchSchema = z
  .object({ action: z.enum(['publish', 'push']), branch: refName, head: objectId })
  .strict()
export type GitRemoteBranch = z.infer<typeof gitRemoteBranchSchema>

export const gitRemoteTargetSchema = z
  .object({
    id: targetId,
    remote: refName,
    branch: refName,
    destination: z.string().max(4096),
    unavailable: z.string().nullable(),
  })
  .strict()
export type GitRemoteTarget = z.infer<typeof gitRemoteTargetSchema>
export const gitRemotePlanSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('resolved'), target: gitRemoteTargetSchema }).strict(),
  z
    .object({
      status: z.literal('choose'),
      targets: z.array(gitRemoteTargetSchema).max(MAX_GIT_REMOTES),
    })
    .strict(),
  z.object({ status: z.literal('unavailable'), message: z.string() }).strict(),
])
export type GitRemotePlan = z.infer<typeof gitRemotePlanSchema>

export const gitRemoteRequestSchema = gitRemoteBranchSchema
  .extend({ targetId, check: z.object({ previousHead: objectId.nullable() }).strict().optional() })
  .strict()
export type GitRemoteRequest = z.infer<typeof gitRemoteRequestSchema>

export const gitRemoteResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('done'), notice: z.string().optional() }).strict(),
  z
    .object({
      status: z.literal('failed'),
      message: z.string(),
      recovery: z.enum(['retry', 'refresh', 'terminal']),
    })
    .strict(),
  z
    .object({
      status: z.literal('unconfirmed'),
      message: z.string(),
      previousHead: objectId.nullable(),
    })
    .strict(),
])
export type GitRemoteResult = z.infer<typeof gitRemoteResultSchema>
