import { z } from 'zod'

import { COMMAND } from '../command-types'

import { ATTACHMENT_LIMITS, attachmentIdSchema } from '../attachments'

import { DISCUSSION_LIMITS } from '../conversation-values'

import { toolGrantScopeSchema, toolModeSchema } from '../tool-settings'

import { teamSchema } from '../team-model'
import { createUserAgentSchema } from '../agent-setup'
import { agentTemplateSchema, savedAgentTemplateSchema } from '../agent-library'

import { appearanceSchema, surfaceTransparencySchema, terminalFontFamilySchema } from '../settings'

import {
  mcpPluginSchema,
  PLUGIN_LIBRARY_LIMIT,
  pluginCredentialsSchema,
  pluginTargetSchema,
} from '../plugin-library'
import { toolImportCommitSchema } from '../tool-import'

import { id, text } from './fields'

import { workspaceTargetSchema, workspaceBaseSchema } from './project'

const pluginIds = z
  .array(id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length)

export const commandSchema = z
  .discriminatedUnion('type', [
    z
      .object({
        ...toolImportCommitSchema.shape,
        type: z.literal(COMMAND.importToolCapabilities),
      })
      .strict(),
    z.object({ type: z.literal(COMMAND.selectProject), projectId: id }),
    z.object({ type: z.literal(COMMAND.selectPersonal) }).strict(),
    z.object({ type: z.literal(COMMAND.startInstant) }).strict(),
    z.object({ type: z.literal(COMMAND.openRecentWorkspace), id }).strict(),
    z.object({ type: z.literal(COMMAND.removeRecentWorkspace), id }).strict(),
    z.object({ type: z.literal(COMMAND.selectWorkspace), projectId: id, path: text }),
    z.object({
      type: z.literal(COMMAND.switchBranch),
      projectId: id,
      branch: text,
      expected: workspaceTargetSchema,
      force: z.boolean().optional(),
    }),
    z.object({
      type: z.literal(COMMAND.createBranch),
      projectId: id,
      name: text,
      base: workspaceBaseSchema,
      checkout: z.boolean(),
      expected: workspaceTargetSchema,
      force: z.boolean().optional(),
    }),
    z.object({
      type: z.literal(COMMAND.createWorktree),
      projectId: id,
      path: text,
      branch: text,
      base: workspaceBaseSchema,
      createBranch: z.boolean(),
      open: z.boolean(),
    }),
    z.object({ type: z.literal(COMMAND.initGitRepository), projectId: id }).strict(),
    z.object({ type: z.literal(COMMAND.refresh), projectId: id }),
    z.object({
      type: z.literal(COMMAND.createDiscussion),
      projectId: id,
      title: text.max(DISCUSSION_LIMITS.title).optional(),
    }),
    z.object({
      type: z.literal(COMMAND.renameDiscussion),
      discussionId: id,
      title: text.max(DISCUSSION_LIMITS.title),
    }),
    z.object({ type: z.literal(COMMAND.archiveDiscussion), discussionId: id }),
    z.object({ type: z.literal(COMMAND.deleteDiscussion), discussionId: id }),
    z.object({
      type: z.literal(COMMAND.revokeToolApprovals),
      discussionId: id,
      toolId: z.string().min(1).max(320).optional(),
      scope: z.enum(['discussion', 'project']).optional(),
    }),
    z.object({
      type: z.literal(COMMAND.setToolMode),
      discussionId: id,
      mode: toolModeSchema,
    }),
    z.object({ type: z.literal(COMMAND.selectMember), discussionId: id, memberId: id }),
    z.object({
      type: z.literal(COMMAND.setContext),
      discussionId: id,
      paths: z.array(z.string()).max(DISCUSSION_LIMITS.contextFiles),
      attachmentIds: z.array(attachmentIdSchema).max(ATTACHMENT_LIMITS.count).optional(),
      expectedContext: z
        .object({
          paths: z.array(z.string()).max(DISCUSSION_LIMITS.contextFiles),
          attachmentIds: z.array(attachmentIdSchema).max(ATTACHMENT_LIMITS.count),
        })
        .optional(),
    }),
    z.object({
      type: z.literal(COMMAND.send),
      discussionId: id,
      memberId: id.optional(),
      submissionId: z.uuidv4().optional(),
      content: z.string().trim().max(DISCUSSION_LIMITS.content),
      attachmentIds: z.array(attachmentIdSchema).max(ATTACHMENT_LIMITS.count).optional(),
      skillId: id.optional(),
    }),
    z.object({
      type: z.literal(COMMAND.compactDiscussion),
      discussionId: id,
      memberId: id.optional(),
      focus: z.string().trim().max(2000).optional(),
    }),
    z.object({
      type: z.literal(COMMAND.stopDiscussion),
      discussionId: id,
      memberId: id.optional(),
    }),
    z.object({
      type: z.literal(COMMAND.saveTeam),
      projectId: id,
      team: teamSchema,
      acknowledgePluginRisk: z.boolean().optional(),
    }),
    z
      .object({
        type: z.literal(COMMAND.createAgent),
        projectId: id,
        agent: createUserAgentSchema,
      })
      .strict(),
    z.object({
      type: z.literal(COMMAND.saveKnowledge),
      projectId: id,
      discussionId: id.nullable(),
      content: text.max(DISCUSSION_LIMITS.knowledge),
      supersedes: id.nullable(),
    }),
    z.object({ type: z.literal(COMMAND.runCheck), discussionId: id, name: text.max(120) }),
    z.object({
      type: z.literal(COMMAND.respond),
      approvalId: id,
      approved: z.boolean(),
      answer: z.string(),
      scope: toolGrantScopeSchema.optional(),
    }),
    z.strictObject({ type: z.literal(COMMAND.saveAgentTemplate), template: agentTemplateSchema }),
    z.strictObject({
      type: z.literal(COMMAND.deleteAgentTemplate),
      id: savedAgentTemplateSchema.shape.id,
      revision: savedAgentTemplateSchema.shape.revision,
    }),
    z.object({ type: z.literal(COMMAND.removeProvider), id }),
    z.object({ type: z.literal(COMMAND.saveAppearance), appearance: appearanceSchema }),
    z.object({
      type: z.literal(COMMAND.saveTransparency),
      reduceTransparency: z.boolean(),
    }),
    z
      .object({
        type: z.literal(COMMAND.saveSurfaceTransparency),
        surfaceTransparency: surfaceTransparencySchema,
      })
      .strict(),
    z
      .object({ type: z.literal(COMMAND.saveUpdateCheck), checkForUpdatesOnStartup: z.boolean() })
      .strict(),
    z.object({
      type: z.literal(COMMAND.saveTerminalFont),
      terminalFontFamily: terminalFontFamilySchema.nullable(),
    }),
    z.object({
      type: z.literal(COMMAND.reloadSettings),
      projectId: id.optional(),
    }),
    z.object({
      type: z.literal(COMMAND.importSkills),
      requestId: z.string().uuid().optional(),
      previewId: z.string().uuid(),
      selected: z.array(z.string().uuid()).min(1).max(PLUGIN_LIBRARY_LIMIT),
      target: pluginTargetSchema.optional(),
      setupId: id.optional(),
      setupEnable: z.boolean().optional(),
    }),
    z.object({
      type: z.literal(COMMAND.addMcpPlugins),
      requestId: z.string().uuid().optional(),
      plugins: z
        .array(z.object({ plugin: mcpPluginSchema, credentials: pluginCredentialsSchema }))
        .min(1)
        .max(PLUGIN_LIBRARY_LIMIT),
      target: pluginTargetSchema.optional(),
      setupId: id.optional(),
      setupEnable: z.boolean().optional(),
    }),
    z.object({
      type: z.literal(COMMAND.useLibraryPlugin),
      id,
      target: pluginTargetSchema,
    }),
    z.object({
      type: z.literal(COMMAND.useLibraryPlugins),
      ids: pluginIds.max(PLUGIN_LIBRARY_LIMIT),
      target: pluginTargetSchema,
      setupId: id.optional(),
    }),
    z.object({
      type: z.literal(COMMAND.useAgentPlugins),
      ids: pluginIds,
      target: pluginTargetSchema,
    }),
    z.object({ type: z.literal(COMMAND.setLibraryPluginEnabled), id, enabled: z.boolean() }),
    z.object({ type: z.literal(COMMAND.removeLibraryPlugin), id }),
    z.object({ type: z.literal(COMMAND.checkMcpIssue), activityId: id }).strict(),
    z.object({ type: z.literal(COMMAND.removeMcpIssueCapability), activityId: id }).strict(),
    z.object({
      type: z.literal(COMMAND.savePluginCredentials),
      id,
      activityId: id.optional(),
      expected: mcpPluginSchema,
      credentials: pluginCredentialsSchema,
      clear: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(100),
    }),
  ])
  .superRefine((command, context) => {
    if (command.type === COMMAND.send && !command.content && !command.attachmentIds?.length)
      context.addIssue({
        code: 'custom',
        message: 'Write a message or attach an image.',
        path: ['content'],
      })
  })

export type WorkspaceCommand = z.infer<typeof commandSchema>
