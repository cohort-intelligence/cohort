import { z } from 'zod'
import { globalSettingsSchema, repositorySettingsSchema } from '../../shared/settings'
import { teamSchema } from '../../shared/team-model'
import { HOST_TOOL } from '../../shared/host-tool-names'

const legacyRole = z.enum(['coordinator', 'specialist', 'implementer', 'reviewer'])

// Keep all other fields for the current schemas to validate after migration.
export const storedTeamSchema = z
  .looseObject({
    members: z.array(z.looseObject({ id: z.string(), role: legacyRole.optional() })),
  })
  .transform((team, context) => {
    if (team.members.every((member) => member.role === undefined)) return team
    const coordinators = team.members.filter((member) => member.role === 'coordinator')
    if (coordinators.length !== 1 || team.members.some((member) => member.role === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['members'],
        message: 'Legacy Teams require a role for every member and exactly one coordinator.',
      })
      return z.NEVER
    }
    const coordinatorId = coordinators[0]!.id
    if ('coordinatorId' in team && team.coordinatorId !== coordinatorId) {
      context.addIssue({
        code: 'custom',
        path: ['coordinatorId'],
        message: 'Coordinator ID conflicts with the legacy coordinator role.',
      })
      return z.NEVER
    }
    const parsed = teamSchema.safeParse({
      ...team,
      coordinatorId,
      members: team.members.map(({ role: _role, ...member }) => member),
    })
    if (!parsed.success) {
      for (const { path, message } of parsed.error.issues)
        context.addIssue({ code: 'custom', path, message })
      return z.NEVER
    }
    const migrated = parsed.data
    const previous = 'app/create_agent'
    const current = `app/${HOST_TOOL.addAgentFromLibrary}`
    const permissions = migrated.tools?.permissions
    if (permissions?.[previous]) {
      if (!permissions[current] || permissions[previous] === 'deny')
        permissions[current] = permissions[previous]
    }
    for (const { tools } of migrated.members) {
      if (tools?.disabled?.includes(previous))
        tools.disabled = [...new Set([...tools.disabled, current])]
    }
    return migrated
  })
  .pipe(teamSchema)

export const storedRepositorySettingsSchema = repositorySettingsSchema.extend({
  team: storedTeamSchema,
})

export const storedGlobalSettingsSchema = z
  .looseObject({
    agentTemplates: z
      .array(
        z
          .looseObject({ role: legacyRole.exclude(['coordinator']).optional() })
          .transform(({ role: _role, ...template }) => template),
      )
      .optional(),
  })
  .pipe(globalSettingsSchema)
