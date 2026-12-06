import { describe, expect, it } from 'vitest'
import {
  deleteDiscussionModal,
  modalCommand,
  removeAgentModal,
} from '../../../src/renderer/workspace/modal-commands'
import { memberFixture, projectFixture } from '../../support/renderer'

describe('modal commands', () => {
  it('retains the explicit rename, archive and delete discussion targets', () => {
    expect(modalCommand({ kind: 'rename', title: ' New title ', discussionId: 'old' })).toEqual({
      type: 'rename-discussion',
      discussionId: 'old',
      title: ' New title ',
    })
    expect(modalCommand({ kind: 'archive', discussionId: 'old' })).toEqual({
      type: 'archive-discussion',
      discussionId: 'old',
    })
    expect(
      modalCommand(
        deleteDiscussionModal({
          id: 'old',
          projectId: 'proj-1',
          title: 'Old topic',
          titleSource: 'user',
          memberId: 'coordinator',
          createdAt: 1,
          updatedAt: 1,
          archived: false,
          contextFiles: [],
          status: 'idle',
          error: null,
          messages: [],
        }),
      ),
    ).toEqual({
      type: 'delete-discussion',
      discussionId: 'old',
    })
  })

  it('builds save-team commands for removing agents while protecting the coordinator', () => {
    const project = projectFixture('proj-1')
    const reviewer = memberFixture('reviewer', 'reviewer')
    reviewer.name = 'Code Reviewer'
    project.team.members.push(reviewer)

    const remove = modalCommand(removeAgentModal(project.id, reviewer), [project])
    expect(remove).toEqual({
      type: 'save-team',
      projectId: 'proj-1',
      acknowledgePluginRisk: true,
      team: {
        ...project.team,
        members: [project.team.members[0]],
      },
    })
    expect(modalCommand(removeAgentModal('missing', reviewer), [project])).toBeNull()
    expect(
      modalCommand(removeAgentModal(project.id, project.team.members[0]!), [project]),
    ).toBeNull()
  })
})
