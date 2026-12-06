import { z } from 'zod'
import { workbenchScopeSchema } from './workbench'
import { GIT_DIFF_LIMITS, gitChangeGroupSchema } from './git-status'
export { GIT_DIFF_LIMITS, gitChangeGroupSchema, type GitChangeGroup } from './git-status'

const path = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\0'))
export const gitChangeSchema = z
  .object({
    path,
    previousPath: path.nullable(),
    status: z.string().length(1),
    conflicted: z.boolean(),
  })
  .strict()
export type GitChange = z.infer<typeof gitChangeSchema>

const snapshot = {
  scope: workbenchScopeSchema,
  directory: z.string().min(1).max(4096),
}
export const gitSnapshotSchema = z.discriminatedUnion('state', [
  z.object({ ...snapshot, state: z.literal('missing-git') }).strict(),
  z.object({ ...snapshot, state: z.literal('not-repository') }).strict(),
  z
    .object({
      ...snapshot,
      state: z.literal('ready'),
      branch: z.string().nullable(),
      head: z.string().nullable(),
      revision: z.string().length(64),
      stagedRevision: z.string().length(64).optional(),
      staged: z.array(gitChangeSchema).max(GIT_DIFF_LIMITS.files),
      changes: z.array(gitChangeSchema).max(GIT_DIFF_LIMITS.files),
    })
    .strict(),
])
export type GitSnapshot = z.infer<typeof gitSnapshotSchema>
export type GitReadySnapshot = Extract<GitSnapshot, { state: 'ready' }>

export const gitSelectionSchema = z.object({ group: gitChangeGroupSchema, path }).strict()
export type GitSelection = z.infer<typeof gitSelectionSchema>
export const gitDiffSchema = z
  .object({
    scope: workbenchScopeSchema,
    selection: gitSelectionSchema,
    revision: z.string().length(64),
    patch: z.string().max(GIT_DIFF_LIMITS.previewBytes),
    binary: z.boolean(),
    limited: z.boolean(),
  })
  .strict()
export type GitDiff = z.infer<typeof gitDiffSchema>

const revision = z.string().length(64)
const paths = z.array(path).min(1).max(GIT_DIFF_LIMITS.files)
export const gitMutationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('stage'), revision, paths }).strict(),
  z.object({ action: z.literal('unstage'), revision, paths }).strict(),
  z
    .object({
      action: z.literal('commit'),
      revision,
      stagedRevision: revision.optional(),
      message: z
        .string()
        .max(GIT_DIFF_LIMITS.message)
        .refine((value) => value.trim().length > 0 && !value.includes('\0')),
    })
    .strict(),
])
export type GitMutation = z.infer<typeof gitMutationSchema>

export interface GitBridge {
  status(scope: z.infer<typeof workbenchScopeSchema>): Promise<GitSnapshot>
  diff(
    scope: z.infer<typeof workbenchScopeSchema>,
    selection: GitSelection,
    revision: string,
  ): Promise<GitDiff>
  mutate(scope: z.infer<typeof workbenchScopeSchema>, mutation: GitMutation): Promise<void>
}
