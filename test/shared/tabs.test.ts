import { describe, expect, it } from 'vitest'
import { defaultTeam } from '../../src/shared/team'
import { personalProject } from '../../src/shared/personal'
import type { Discussion, Message, WorkspaceSnapshot } from '../../src/shared/contracts'
import {
  agentMessages,
  agentTabs,
  conversationKey,
  discussionSelection,
  emptyWorkspaceView,
  parseWorkspaceView,
  reconcileWorkspaceView,
} from '../../src/shared/tabs'

const team = defaultTeam()
const coordinator = team.members[0]!
const specialist = {
  ...coordinator,
  id: 'specialist',
  name: 'Specialist',
}
const topic = (id: string, projectId = 'p', memberId = coordinator.id): Discussion => ({
  id,
  projectId,
  memberId,
  title: id,
  titleSource: 'user',
  createdAt: 0,
  updatedAt: 0,
  archived: false,
  contextFiles: [],
  messages: [],
  status: 'idle',
  error: null,
})
const snapshot = {
  activeProjectId: 'p',
  projects: [{ id: 'p', team: { ...team, members: [coordinator, specialist] } }],
  discussions: [topic('a'), topic('b')],
} as WorkspaceSnapshot

describe('independent discussion and agent axes', () => {
  it('preserves personal history selection and drafts separately from repository discussions', () => {
    const personal = personalProject('private-runtime')
    const state = {
      ...snapshot,
      personal,
      activeProjectId: null,
      discussions: [...snapshot.discussions, topic('private', personal.id)],
    }
    const view = emptyWorkspaceView()
    view.projects[personal.id] = { discussionId: 'private', memberId: coordinator.id }
    const key = conversationKey(personal.id, 'private', coordinator.id)
    view.drafts[key] = 'Personal draft'
    const next = reconcileWorkspaceView(view, state)
    expect(next.projects[personal.id]!.discussionId).toBe('private')
    expect(next.drafts[key]).toBe('Personal draft')
    expect(next.projects.p!.discussionId).toBe('a')
    expect(next.drafts[conversationKey('p', 'private', coordinator.id)]).toBeUndefined()
  })

  it('starts Personal on its empty draft rather than selecting old history implicitly', () => {
    const personal = personalProject('private-runtime')
    const state: WorkspaceSnapshot = {
      ...snapshot,
      personal,
      discussions: [
        {
          ...topic('old', personal.id),
          messages: [
            {
              id: 'message',
              role: 'user' as const,
              memberId: null,
              content: 'Previous chat',
              createdAt: 0,
              status: 'complete' as const,
            },
          ],
        },
      ],
    }
    expect(
      reconcileWorkspaceView(emptyWorkspaceView(), state).projects.personal!.discussionId,
    ).toBeNull()
    state.discussions.push(topic('new', personal.id))
    expect(
      reconcileWorkspaceView(emptyWorkspaceView(), state).projects.personal!.discussionId,
    ).toBe('new')
  })
  it('derives every tab from members and falls back deterministically after removal', () => {
    expect(agentTabs({ ...team, members: [specialist, coordinator] }, specialist.id)).toEqual({
      ids: [specialist.id, coordinator.id],
      activeId: specialist.id,
    })
    expect(agentTabs({ ...team, members: [specialist, coordinator] }, 'removed').activeId).toBe(
      coordinator.id,
    )
  })
  it('preserves project selections and isolates drafts by all three axes', () => {
    const view = reconcileWorkspaceView(emptyWorkspaceView(), snapshot)
    view.projects.p = { discussionId: 'b', memberId: specialist.id }
    view.drafts[conversationKey('p', 'b', specialist.id)] = 'private draft'
    const next = reconcileWorkspaceView(view, { ...snapshot, activeProjectId: 'other' })
    expect(next.projects.p).toEqual(view.projects.p)
    expect(next.drafts[conversationKey('p', 'b', coordinator.id)]).toBeUndefined()
    expect(next.drafts[conversationKey('other', 'b', specialist.id)]).toBeUndefined()
    expect(conversationKey('a:b', 'c', 'd')).not.toBe(conversationKey('a', 'b:c', 'd'))
  })

  it('remembers discussions by directory across reloads, branch changes and deletion', () => {
    const primary = { ...snapshot.projects[0]!, path: '/repo' }
    const linked = {
      ...primary,
      workspace: {
        id: 'w',
        path: '/linked',
        branch: 'feature',
        head: 'abc',
        repositoryPath: '/repo/.git',
      },
    }
    const view = reconcileWorkspaceView(emptyWorkspaceView(), { ...snapshot, projects: [primary] })
    view.projects.p = discussionSelection(linked, view.projects.p, 'b', specialist.id)
    const restored = parseWorkspaceView(JSON.stringify(view))
    const back = reconcileWorkspaceView(restored, { ...snapshot, projects: [primary] })
    expect(back.projects.p).toMatchObject({ discussionId: 'a', memberId: specialist.id })
    const switched = {
      ...snapshot,
      projects: [
        { ...linked, workspace: { ...linked.workspace, id: 'new', branch: 'other', head: 'def' } },
      ],
    }
    expect(reconcileWorkspaceView(back, switched).projects.p?.discussionId).toBe('b')
    const removed = reconcileWorkspaceView(back, { ...switched, discussions: [topic('a')] })
    expect(removed.projects.p?.discussionId).toBe('a')
    expect(reconcileWorkspaceView(removed, switched).projects.p?.discussionId).toBe('a')
  })

  it('does not replace view state when only conversation content changes', () => {
    const view = reconcileWorkspaceView(emptyWorkspaceView(), snapshot)
    const updated = {
      ...snapshot,
      discussions: snapshot.discussions.map((discussion) => ({ ...discussion, updatedAt: 100 })),
    }
    expect(reconcileWorkspaceView(view, updated)).toBe(view)
  })

  it('rejects removed goal drafts rather than migrating them into the current conversation', () => {
    const stored = JSON.stringify({
      ...emptyWorkspaceView(),
      goals: {
        [conversationKey('p', 'a', 'goal')]: {
          instruction: 'Saved goal',
          scope: '',
          attachments: [],
        },
      },
    })
    expect(() => parseWorkspaceView(stored)).toThrow(/goals/)
  })
  it('keeps archived history selected and falls back only for a removed member', () => {
    const view = reconcileWorkspaceView(emptyWorkspaceView(), snapshot)
    view.projects.p = { discussionId: 'b', memberId: specialist.id }
    view.drafts[conversationKey('p', 'b', specialist.id)] = 'orphan retained'
    const next = reconcileWorkspaceView(view, {
      ...snapshot,
      projects: [{ ...snapshot.projects[0]!, team }],
      discussions: [topic('a'), { ...topic('b'), archived: true }],
    })
    expect(next.projects.p).toEqual({ discussionId: 'b', memberId: coordinator.id })
    expect(next.drafts[conversationKey('p', 'a', coordinator.id)]).toBeUndefined()
  })

  it('retains image drafts by project, discussion and recipient through reconciliation', () => {
    const key = conversationKey('p', 'a', specialist.id)
    const image = {
      id: 'a'.repeat(64),
      name: 'screen.png',
      kind: 'image' as const,
      mediaType: 'image/png',
      bytes: 100,
    }
    const view = parseWorkspaceView(
      JSON.stringify({ ...emptyWorkspaceView(), imageDrafts: { [key]: [image] } }),
    )
    const next = reconcileWorkspaceView(view, snapshot)
    expect(next.imageDrafts?.[key]).toEqual([image])
    expect(next.imageDrafts?.[conversationKey('p', 'a', coordinator.id)]).toBeUndefined()
    expect(next.imageDrafts?.[conversationKey('p', 'b', specialist.id)]).toBeUndefined()
    expect(next.imageDrafts?.[conversationKey('other', 'a', specialist.id)]).toBeUndefined()
  })
})

describe('recipient history attribution', () => {
  const message = (
    id: string,
    role: Message['role'],
    memberId: string | null,
    recipientId?: string,
    inputSource?: Message['inputSource'],
  ): Message => ({
    id,
    role,
    memberId,
    recipientId,
    inputSource,
    content: id,
    createdAt: 0,
    status: 'complete',
  })
  it('keeps coordinator inputs out of the coordinator author history', () => {
    const discussion = {
      ...topic('a'),
      messages: [
        message('human', 'user', null, coordinator.id, 'user'),
        message('aggregation', 'assistant', coordinator.id),
        message('delegation', 'user', coordinator.id, specialist.id, 'coordinator'),
        message('specialist reply', 'assistant', specialist.id),
      ],
    }
    expect(agentMessages(discussion, coordinator.id).map((item) => item.id)).toEqual([
      'human',
      'aggregation',
    ])
    expect(agentMessages(discussion, specialist.id).map((item) => item.id)).toEqual([
      'delegation',
      'specialist reply',
    ])
  })
})
