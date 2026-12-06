import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { idleEvent, sdk } from '../agents/adapters/copilot/test-support'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  sdk.listener?.(idleEvent())
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
})

async function fixture() {
  const controller = new WorkspaceController(join(await temporaryDirectory(), 'app-data'))
  controllers.push(controller)
  await controller.initialize()
  const { profile } = await controller.saveProvider({
    name: 'Local endpoint',
    provider: { type: 'openai', wireApi: 'completions', baseUrl: 'http://127.0.0.1:11434/v1' },
    environment: [],
  })
  const project = (await controller.openProject(await makeRepository())).projects[0]!
  const reference = { type: 'profile' as const, id: profile.id }
  const team = structuredClone(project.team)
  team.defaults = { ...team.defaults, provider: reference, model: 'fixture-model' }
  return { controller, projectId: project.id, team, reference, profile }
}

describe('workspace Provider connections', () => {
  it('protects connection references in Team and Agent settings without rebinding them', async () => {
    const { controller, projectId, team, reference, profile } = await fixture()
    const save = () => controller.command({ type: 'save-team', projectId, team })
    const remove = () => controller.command({ type: 'remove-provider', id: profile.id })
    await save()
    await expect(remove()).rejects.toThrow('Change its Team and Agent bindings')
    team.members[0]!.provider = reference
    team.members[0]!.model = 'explicit-model'
    team.defaults.provider = undefined
    team.defaults.model = null
    await save()
    await expect(remove()).rejects.toThrow('Change its Team and Agent bindings')
    team.members[0]!.provider = undefined
    team.members[0]!.model = null
    await save()
    await remove()
    team.members[0]!.provider = reference
    await expect(save()).rejects.toThrow('is unavailable. Configure it in Providers')
    expect(controller.team(projectId).members[0]!.provider).toBeUndefined()
  })
})
