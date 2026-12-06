import { describe, expect, it } from 'vitest'
import { defaultTeam } from '../../../src/shared/team'
import type { Plugin } from '../../../src/shared/contracts'
import {
  pluginTargetState,
  samePluginDefinition,
  selectImportedPlugins,
} from '../../../src/renderer/plugins/plugin-import-target'
import { snapshotFixture } from '../../support/renderer'

const skill: Plugin = {
  id: 'imported-skill',
  type: 'skill',
  name: 'Imported',
  enabled: true,
  directory: 'fixture',
}

describe('Contextual capability selection', () => {
  it('merges definitions and selections without mutating drafts, defaults or unrelated edits', () => {
    const team = defaultTeam()
    const member = {
      ...team.members[0]!,
      name: 'Unsaved name',
      prompt: 'Unsaved instructions',
      settingsMode: 'explicit' as const,
    }
    const before = structuredClone(team)
    const next = selectImportedPlugins(team, member, [skill])
    expect(next.member).toMatchObject({
      name: member.name,
      prompt: member.prompt,
      plugins: [skill.id],
    })
    expect(next.team.plugins).toEqual([skill])
    expect(next.team.defaults).toEqual(team.defaults)
    expect(team).toEqual(before)
    expect(member.plugins).toEqual([])
  })

  it('rejects definition conflicts and never partially changes the original draft', () => {
    const team = defaultTeam()
    team.plugins = [{ ...skill, directory: 'different-definition' }]
    const before = structuredClone(team)
    expect(() =>
      selectImportedPlugins(team, team.members[0]!, [{ ...skill, id: 'another' }, skill]),
    ).toThrow('differs from the draft definition')
    expect(team).toEqual(before)
  })

  it('treats an incomplete Team definition as a conflict without throwing during comparison', () => {
    const team = defaultTeam()
    const incomplete = { ...skill, name: '' }
    team.plugins = [incomplete]
    expect(samePluginDefinition(incomplete, skill)).toBe(false)
    expect(() => selectImportedPlugins(team, team.members[0]!, [skill])).toThrow(
      'differs from the draft definition',
    )
  })

  it('does not fall back to a saved member when the originating draft is gone', () => {
    const snapshot = snapshotFixture()
    expect(
      pluginTargetState(snapshot, {
        projectId: 'project',
        memberId: 'coordinator',
        draft: {
          saveLabel: 'Save Agent',
          read: () => undefined,
          apply: () => {
            throw new Error('Must not apply')
          },
        },
      }),
    ).toBeUndefined()
  })
})
