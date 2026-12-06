import { describe, expect, it } from 'vitest'
import { snapshotFixture } from '../../support/renderer'
import { reconcileSnapshot } from '../../../src/renderer/workspace/reconcile-snapshot'

describe('workspace snapshot references', () => {
  it('retains unchanged histories while replacing streamed messages and removed fields', () => {
    const previous = snapshotFixture()
    previous.discussions.push({
      id: 'discussion',
      projectId: 'project',
      title: 'Topic',
      titleSource: 'user',
      memberId: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      contextFiles: [],
      status: 'running',
      error: null,
      messages: [
        {
          id: 'completed',
          role: 'assistant',
          memberId: 'coordinator',
          content: 'Retained answer',
          status: 'complete',
          createdAt: 1,
        },
        {
          id: 'streaming',
          runId: 'run',
          role: 'assistant',
          memberId: 'coordinator',
          content: 'First',
          status: 'streaming',
          createdAt: 2,
        },
      ],
    })
    expect(reconcileSnapshot(previous, structuredClone(previous))).toBe(previous)
    const received = structuredClone(previous)
    received.discussions[0]!.messages[1]!.content = 'Second'
    delete received.discussions[0]!.messages[1]!.runId
    const next = reconcileSnapshot(previous, received)
    expect(next).not.toBe(previous)
    expect(next.projects).toBe(previous.projects)
    expect(next.activities).toBe(previous.activities)
    expect(next.discussions[0]!.messages[0]).toBe(previous.discussions[0]!.messages[0])
    expect(next.discussions[0]!.messages[1]).toMatchObject({ content: 'Second' })
    expect(next.discussions[0]!.messages[1]).not.toHaveProperty('runId')
    expect(previous.discussions[0]!.messages[1]).toMatchObject({ content: 'First', runId: 'run' })
  })
})
