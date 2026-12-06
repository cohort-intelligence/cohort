import { z } from 'zod'

export const UNMERGED_GIT_STATUSES: readonly string[] = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']

export function isUnmergedGitStatus(status: string): boolean {
  return UNMERGED_GIT_STATUSES.includes(status.trim())
}

export const GIT_DIFF_LIMITS = {
  files: 5_000,
  message: 4_096,
  previewBytes: 512 * 1024,
  previewLines: 5_000,
} as const

export const gitChangeGroupSchema = z.enum(['staged', 'changes'])
export type GitChangeGroup = z.infer<typeof gitChangeGroupSchema>
