import { z } from 'zod'

import { teamSchema } from '../team-model'

import { id, text } from './fields'

export const codeStateSchema = z.object({
  id,
  head: z.string().nullable(),
  capturedAt: z.number(),
  fileCount: z.number(),
})

export type CodeState = z.infer<typeof codeStateSchema>

export const fileSchema = z.object({ path: z.string(), size: z.number() })

export type ProjectFile = z.infer<typeof fileSchema>

export const changeSchema = z.object({
  path: z.string(),
  previousPath: z.string().nullable(),
  status: z.string(),
})

export type FileChange = z.infer<typeof changeSchema>

export const changeSummarySchema = z.object({
  files: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
})

export type ChangeSummary = z.infer<typeof changeSummarySchema>

export const workspaceTargetSchema = z.object({
  path: text,
  branch: z.string().nullable(),
  head: z.string().nullable(),
})

export const sourceWorkspaceSchema = workspaceTargetSchema.extend({
  id,
  repositoryPath: text.nullable(),
})

export type SourceWorkspace = z.infer<typeof sourceWorkspaceSchema>

export const gitWorktreeSchema = workspaceTargetSchema.extend({
  main: z.boolean(),
  locked: z.string().nullable(),
  prunable: z.string().nullable(),
})

export type GitWorktree = z.infer<typeof gitWorktreeSchema>

export const gitBranchSchema = z.object({ name: text, head: text })

export type GitBranch = z.infer<typeof gitBranchSchema>

export const workspaceBaseSchema = z.object({
  kind: z.enum(['branch', 'worktree']),
  value: text,
  head: text,
})

export type WorkspaceBase = z.infer<typeof workspaceBaseSchema>

export const projectSchema = z.object({
  id,
  path: text,
  name: text,
  branch: z.string().nullable(),
  team: teamSchema,
  files: z.array(fileSchema),
  changes: z.array(changeSchema),
  changeSummary: changeSummarySchema.optional(),
  scripts: z.record(z.string(), z.string()),
  codeState: codeStateSchema.nullable(),
  scanError: z.string().nullable(),
  lastOpenedAt: z.number(),
  workspace: sourceWorkspaceSchema.optional(),
  worktrees: z.array(gitWorktreeSchema).optional(),
  branches: z.array(gitBranchSchema).optional(),
  gitOperation: z.string().nullable().optional(),
  settingsHash: z.string().optional(),
  settingsError: z.string().nullable().optional(),
  settingsPath: z.string().optional(),
})

export type Project = z.infer<typeof projectSchema>

export const recentWorkspaceSchema = z
  .object({
    id,
    projectId: id,
    path: text.max(4096),
    name: text,
    branch: z.string().nullable(),
    worktree: z.boolean(),
    lastOpenedAt: z.number(),
  })
  .strict()

export type RecentWorkspace = z.infer<typeof recentWorkspaceSchema>

export const fileViewSchema = z.object({
  path: z.string(),
  content: z.string(),
  language: z.string(),
})

export type FileView = z.infer<typeof fileViewSchema>
