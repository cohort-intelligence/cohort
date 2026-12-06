import { describe, expect, it } from 'vitest'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { FakeHarness, controllers, fixture } from './controller-fixture'

describe('live discussion tool permissions', () => {
  it('restores a discussion mode without inheriting it in a new discussion or exporting local trust', async () => {
    const f = await fixture()
    const savedTeam = f.controller.team(f.projectId)
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
      title: 'Separate permissions',
    })
    const other = created.discussions.find((entry) => entry.title === 'Separate permissions')!
    expect(created.toolPolicies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ discussionId: f.discussionId, mode: 'allow_all' }),
        expect.objectContaining({ discussionId: other.id, mode: 'manual' }),
      ]),
    )
    await f.controller.shutdown()
    const restored = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restored)
    const loaded = await restored.initialize()
    expect(loaded.toolPolicies).toEqual(created.toolPolicies)
    expect(loaded.projects[0]!.team).toEqual(savedTeam)
    expect(await new WorkspaceStore(f.directory).load()).not.toHaveProperty('toolPolicies')
  })
})
