import { z } from 'zod'

import { toolCatalogEntrySchema, toolPolicySchema } from '../tool-settings'

import { settingsSnapshotSchema } from '../settings'
import { appInfoSchema, updateStateSchema } from '../app-updates'

import {
  pluginCheckSchema,
  pluginCredentialNamesSchema,
  pluginImportResultSchema,
} from '../plugin-library'
import { toolImportProgressSchema } from '../tool-import'

import { providerProfileSchema } from '../provider-profiles'
import { modelConnectionSchema } from '../model-connections'
import { NATIVE_MODEL_PROVIDER } from '../model-provider'

import { id } from './fields'

import { discussionSchema, knowledgeSchema } from './conversation'

import { projectSchema, recentWorkspaceSchema } from './project'
import { PERSONAL_SPACE_ID } from '../personal'

import {
  checkSchema,
  executionSchema,
  activitySchema,
  approvalSchema,
  agentRunSchema,
  connectionSchema,
} from './runtime'

export const persistentStateSchema = z.object({
  version: z.literal(2),
  activeProjectId: id.nullable(),
  projects: z.array(projectSchema),
  personal: projectSchema.refine((project) => project.id === PERSONAL_SPACE_ID).optional(),
  recentWorkspaces: z.array(recentWorkspaceSchema).max(20).optional(),
  discussions: z.array(discussionSchema),
  knowledge: z.array(knowledgeSchema),
  executions: z.array(executionSchema),
  checks: z.array(checkSchema),
  activities: z.array(activitySchema),
})

export type PersistentState = z.infer<typeof persistentStateSchema>

export const snapshotSchema = persistentStateSchema.extend({
  approvals: z.array(approvalSchema),
  agentRuns: z.array(agentRunSchema).optional(),
  storageError: z.string().nullable(),
  connection: connectionSchema,
  modelConnections: z
    .array(modelConnectionSchema)
    .max(1000 + Object.keys(NATIVE_MODEL_PROVIDER).length)
    .optional(),
  providers: z.array(providerProfileSchema).optional(),
  settings: settingsSnapshotSchema.optional(),
  appInfo: appInfoSchema.optional(),
  update: updateStateSchema.optional(),
  pluginChecks: z.array(pluginCheckSchema).optional(),
  pluginCredentialNames: pluginCredentialNamesSchema.optional(),
  pluginImportResult: pluginImportResultSchema.nullable().optional(),
  toolImportProgress: toolImportProgressSchema.nullable().optional(),
  toolPolicies: z.array(toolPolicySchema).optional(),
  toolCatalog: z.array(toolCatalogEntrySchema).optional(),
})

export type WorkspaceSnapshot = z.infer<typeof snapshotSchema>
