import { describe, expect, it } from 'vitest'
import { defaultTeam } from '../../src/shared/team'
import { teamSchema } from '../../src/shared/contracts'
import {
  agentDraftDirty,
  agentDraftKey,
  agentDraftStale,
  agentRuntimeDraftDirty,
  agentRuntimeDraftStale,
  createAgentCardDraft,
  reconcileAgentCardDrafts,
  syncAgentRuntimeDraft,
} from '../../src/shared/agent-drafts'

const team = defaultTeam()
const member = team.members[0]!
const key = agentDraftKey('project', member.id)

describe('Agent configuration drafts', () => {
  it('separates projects and agents without depending on a discussion', () => {
    expect(agentDraftKey('a:b', 'c')).not.toBe(agentDraftKey('a', 'b:c'))
    expect(agentDraftKey('project', member.id)).not.toBe(agentDraftKey('other', member.id))
    expect(agentDraftKey('project', member.id)).not.toBe(agentDraftKey('project', 'other'))
  })

  it('retains incomplete edits and shared Plugin edits during navigation', () => {
    const saved = createAgentCardDraft(team, member)
    const draft = {
      ...saved,
      value: {
        ...saved.value,
        member: { ...member, name: '', prompt: '' },
        defaultPlugins: ['new-skill'],
        plugins: [
          { id: 'new-skill', type: 'skill' as const, name: 'Draft', enabled: false, directory: '' },
        ],
      },
    }
    const drafts = { [key]: draft }
    expect(agentDraftDirty(draft)).toBe(true)
    expect(reconcileAgentCardDrafts(drafts, [{ id: 'project', team }])).toBe(drafts)
    expect(drafts[key]!.base.member).toEqual(member)
  })

  it('refreshes untouched configurations and resets stale feedback', () => {
    const draft = { ...createAgentCardDraft(team, member), error: 'Old error' }
    const updated = { ...member, name: 'Updated' }
    const nextTeam = { ...team, members: [updated] }
    const next = reconcileAgentCardDrafts({ [key]: draft }, [{ id: 'project', team: nextTeam }])
    expect(next[key]).toEqual(createAgentCardDraft(nextTeam, updated))
    expect(agentDraftDirty(next[key]!)).toBe(false)
  })

  it('retains dirty drafts and marks changed saved member or shared Plugins as stale', () => {
    const saved = createAgentCardDraft(team, member)
    const draft = { ...saved, value: { ...saved.value, member: { ...member, name: 'My draft' } } }
    const updated = { ...member, prompt: 'New saved instructions' }
    const nextTeam = { ...team, members: [updated] }
    const drafts = { [key]: draft }
    expect(reconcileAgentCardDrafts(drafts, [{ id: 'project', team: nextTeam }])).toBe(drafts)
    expect(agentDraftStale(draft, nextTeam, updated)).toBe(true)
    expect(
      agentDraftStale(
        draft,
        { ...team, defaults: { ...team.defaults, plugins: ['skill'] } },
        member,
      ),
    ).toBe(true)
  })

  it('does not conflict with unrelated members or Team defaults', () => {
    const saved = createAgentCardDraft(team, member)
    const nextTeam = {
      ...team,
      defaults: { ...team.defaults, model: 'new-default' },
      members: [member, { ...member, id: 'other', name: 'Other', role: 'specialist' as const }],
    }
    expect(agentDraftStale(saved, nextTeam, member)).toBe(false)
  })

  it('does not treat schema serialization key order as an edit or a saved conflict', () => {
    const saved = createAgentCardDraft(team, member)
    const parsedTeam = teamSchema.parse(team)
    const parsedMember = parsedTeam.members[0]!
    const parsedDraft = createAgentCardDraft(parsedTeam, parsedMember)
    expect(agentDraftStale(saved, parsedTeam, parsedMember)).toBe(false)
    expect(agentDraftDirty({ ...saved, value: parsedDraft.value })).toBe(false)
  })

  it('retains in-flight state until the save settles', () => {
    const draft = { ...createAgentCardDraft(team, member), saving: true }
    const drafts = { [key]: draft }
    expect(
      reconcileAgentCardDrafts(drafts, [
        { id: 'project', team: { ...team, members: [{ ...member, name: 'Just saved' }] } },
      ]),
    ).toBe(drafts)
  })

  it('prunes removed agents but keeps drafts in other projects', () => {
    const draft = createAgentCardDraft(team, member)
    const otherKey = agentDraftKey('other', member.id)
    const removedKey = agentDraftKey('project', 'removed')
    const drafts = { [key]: draft, [otherKey]: draft, [removedKey]: draft }
    expect(
      reconcileAgentCardDrafts(drafts, [
        { id: 'project', team },
        { id: 'other', team },
      ]),
    ).toEqual({ [key]: draft, [otherKey]: draft })
  })

  it('distinguishes runtime edits from unrelated Agent Card drafts', () => {
    const saved = createAgentCardDraft(team, member)
    const draft = {
      ...saved,
      value: {
        ...saved.value,
        member: { ...member, name: '', prompt: '', plugins: ['unsaved'] },
      },
    }
    expect(agentDraftDirty(draft)).toBe(true)
    expect(agentRuntimeDraftDirty(draft)).toBe(false)
    draft.value.member.model = 'edited-model'
    expect(agentRuntimeDraftDirty(draft)).toBe(true)
  })

  it('detects runtime conflicts without blocking on saved Plugin or instruction changes', () => {
    const saved = createAgentCardDraft(team, member)
    const updated = { ...member, prompt: 'Updated instructions', plugins: ['saved-skill'] }
    const nextTeam = { ...team, members: [updated] }
    expect(agentRuntimeDraftStale(saved, nextTeam, updated)).toBe(false)
    expect(agentRuntimeDraftStale(saved, nextTeam, { ...updated, model: 'external-model' })).toBe(
      true,
    )
    expect(
      agentRuntimeDraftStale(
        saved,
        {
          ...nextTeam,
          defaults: {
            ...nextTeam.defaults,
            provider: { type: 'claude-code' },
          },
        },
        updated,
      ),
    ).toBe(true)
  })

  it('settles runtime saves without discarding or staling unrelated Card edits', () => {
    const saved = createAgentCardDraft(team, member)
    const draft = {
      ...saved,
      error: 'Previous error',
      value: {
        ...saved.value,
        member: {
          ...member,
          name: 'Unsaved name',
          plugins: ['unsaved-skill'],
          model: 'saved-model',
        },
      },
    }
    const updated = { ...member, model: 'saved-model', reasoningEffort: 'high' as const }
    const nextTeam = teamSchema.parse({ ...team, members: [updated] })
    const savedMember = nextTeam.members[0]!
    const next = syncAgentRuntimeDraft(draft, nextTeam, savedMember)
    expect(next.base.member).toEqual(updated)
    expect(next.value.member).toMatchObject({
      name: 'Unsaved name',
      plugins: ['unsaved-skill'],
      model: 'saved-model',
      reasoningEffort: 'high',
    })
    expect(next.error).toBeNull()
    expect(agentDraftDirty(next)).toBe(true)
    expect(agentDraftStale(next, nextTeam, updated)).toBe(false)
    expect(agentRuntimeDraftDirty(next)).toBe(false)
    expect(agentRuntimeDraftStale(next, nextTeam, updated)).toBe(false)
  })

  it('reloads only runtime fields and retains unrelated conflict protection', () => {
    const saved = createAgentCardDraft(team, member)
    const draft = {
      ...saved,
      value: {
        ...saved.value,
        member: { ...member, name: 'Unsaved name', model: 'draft-model' },
      },
    }
    const updated = { ...member, prompt: 'Saved elsewhere', model: 'external-model' }
    const nextTeam = { ...team, members: [updated] }
    const next = syncAgentRuntimeDraft(draft, nextTeam, updated)
    expect(next.value.member.name).toBe('Unsaved name')
    expect(next.value.member.model).toBe('external-model')
    expect(next.value.member.prompt).toBe(member.prompt)
    expect(agentRuntimeDraftStale(next, nextTeam, updated)).toBe(false)
    expect(agentDraftStale(next, nextTeam, updated)).toBe(true)
  })
})
