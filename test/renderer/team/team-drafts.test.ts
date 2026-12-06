import type { Dispatch, SetStateAction } from 'react'
import { describe, expect, it } from 'vitest'
import { projectFixture } from '../../support/renderer'
import type { TeamDefinition } from '../../../src/shared/contracts'
import {
  createTeamDraft,
  reconcileTeamDrafts,
  teamDraftDirty,
  teamDraftStale,
  type TeamDrafts,
} from '../../../src/renderer/team/team-drafts'
import { teamDraftBinding } from '../../../src/renderer/team/useTeamDraftCache'

function withCoordinatorPrompt(team: TeamDefinition, prompt: string): TeamDefinition {
  return {
    ...team,
    members: team.members.map((member, index) => (index === 0 ? { ...member, prompt } : member)),
  }
}

describe('Team editor draft ownership', () => {
  it('preserves structured and invalid JSON drafts when the saved Team changes', () => {
    const project = projectFixture()
    const draft = {
      ...createTeamDraft(project.team),
      team: withCoordinatorPrompt(project.team, 'Local draft'),
      advanced: true,
      configuration: '{ incomplete',
    }
    const updated = {
      ...project,
      team: withCoordinatorPrompt(project.team, 'External update'),
    }
    const drafts = { [project.id]: draft }
    expect(teamDraftDirty(draft)).toBe(true)
    expect(teamDraftStale(draft, updated.team)).toBe(true)
    expect(reconcileTeamDrafts(drafts, [updated])).toBe(drafts)
    expect(reconcileTeamDrafts(drafts, [updated])[project.id]?.configuration).toBe('{ incomplete')
  })

  it('refreshes clean drafts, retains pending saves and removes closed projects', () => {
    const project = projectFixture()
    const draft = createTeamDraft(project.team)
    const updated = { ...project, team: withCoordinatorPrompt(project.team, 'Updated') }
    expect(teamDraftDirty(draft)).toBe(false)
    const refreshed = reconcileTeamDrafts({ [project.id]: draft }, [updated])
    expect(refreshed[project.id]?.team.members[0]?.prompt).toBe('Updated')
    const saving = { [project.id]: { ...draft, saving: true } }
    expect(reconcileTeamDrafts(saving, [updated])).toBe(saving)
    expect(reconcileTeamDrafts(saving, [])).toEqual({})
  })

  it('settles a save into its originating project without replacing another project draft', async () => {
    let drafts: TeamDrafts = {}
    const setDrafts: Dispatch<SetStateAction<TeamDrafts>> = (update) => {
      drafts = typeof update === 'function' ? update(drafts) : update
    }
    const project = projectFixture()
    const other = projectFixture('other')
    const original = teamDraftBinding(drafts, setDrafts, project)
    original.changeDraft((current) => ({
      ...current,
      team: withCoordinatorPrompt(current.team, 'Saving draft'),
      saving: true,
    }))
    teamDraftBinding(drafts, setDrafts, other).changeDraft((current) => ({
      ...current,
      team: withCoordinatorPrompt(current.team, 'Other draft'),
    }))
    const retained = drafts[other.id]
    await Promise.resolve()
    original.changeDraft(() => createTeamDraft(withCoordinatorPrompt(project.team, 'Saved')))
    original.changeDraft((current) => ({ ...current, saving: false }))
    expect(drafts[project.id]?.team.members[0]?.prompt).toBe('Saved')
    expect(drafts[project.id]?.saving).toBe(false)
    expect(drafts[other.id]).toBe(retained)
  })

  it('treats edits to the advanced representation as unsaved even without card changes', () => {
    const project = projectFixture()
    const draft = createTeamDraft(project.team)
    expect(teamDraftDirty({ ...draft, advanced: true })).toBe(false)
    expect(teamDraftDirty({ ...draft, advanced: true, configuration: '{' })).toBe(true)
  })
})
