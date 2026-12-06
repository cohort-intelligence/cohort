import { describe, expect, it } from 'vitest'
import type { Dispatch, SetStateAction } from 'react'
import {
  agentDraftKey,
  createAgentCardDraft,
  reconcileAgentCardDrafts,
  type AgentCardDrafts,
} from '../../../src/shared/agent-drafts'
import { agentDraftBinding } from '../../../src/renderer/conversation/useAgentDraftCache'
import { memberFixture, projectFixture } from '../../support/renderer'

describe('Agent Card draft ownership', () => {
  it('settles an asynchronous save into its captured project and member after navigation', async () => {
    let drafts: AgentCardDrafts = {}
    const setDrafts: Dispatch<SetStateAction<AgentCardDrafts>> = (update) => {
      drafts = typeof update === 'function' ? update(drafts) : update
    }
    const project = projectFixture()
    const member = project.team.members[0]!
    const original = agentDraftBinding(drafts, setDrafts, project, member)
    original.changeDraft((current) => ({
      ...current,
      saving: true,
      value: { ...current.value, member: { ...member, name: 'Edited' } },
    }))
    let settle!: () => void
    const saving = new Promise<void>((resolve) => {
      settle = resolve
    })
    const settlement = saving.then(() => {
      original.changeDraft(() => createAgentCardDraft(project.team, { ...member, name: 'Saved' }))
      original.changeDraft((current) => ({ ...current, saving: false }))
    })

    const other = projectFixture('other-project')
    const otherMember = memberFixture('other-member', 'specialist')
    other.team.members.push(otherMember)
    agentDraftBinding(drafts, setDrafts, other, otherMember).changeDraft((current) => ({
      ...current,
      error: 'Retained elsewhere',
    }))
    const otherDraft = drafts[agentDraftKey(other.id, otherMember.id)]
    settle()
    await settlement
    expect(drafts[agentDraftKey(project.id, member.id)]?.value.member.name).toBe('Saved')
    expect(drafts[agentDraftKey(project.id, member.id)]?.saving).toBe(false)
    expect(drafts[agentDraftKey(other.id, otherMember.id)]).toBe(otherDraft)
  })

  it('updates the latest cached draft and retains saving state through snapshot reconciliation', () => {
    const project = projectFixture()
    const member = project.team.members[0]!
    const key = agentDraftKey(project.id, member.id)
    let drafts: AgentCardDrafts = {}
    const setDrafts: Dispatch<SetStateAction<AgentCardDrafts>> = (update) => {
      drafts = typeof update === 'function' ? update(drafts) : update
    }
    const binding = agentDraftBinding(drafts, setDrafts, project, member)
    binding.changeDraft((current) => ({ ...current, saving: true, error: 'First' }))
    const savedProject = {
      ...project,
      team: { ...project.team, members: [{ ...member, name: 'Updated' }] },
    }
    drafts = reconcileAgentCardDrafts(drafts, [savedProject])
    binding.changeDraft((current) => ({ ...current, error: 'Latest' }))
    expect(drafts[key]).toMatchObject({ saving: true, error: 'Latest' })
    expect(drafts[key]?.base.member.name).toBe(member.name)
  })
})
