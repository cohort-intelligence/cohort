import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageEvent, sdk, seedCopilotConnection } from '../agents/adapters/copilot/test-support'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { ProviderStore } from '../../../src/main/providers/store'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { StoragePaths } from '../../../src/main/storage/paths'
import { testCredentialCipher } from '../../support/credential-cipher'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.unstubAllEnvs()
})

describe('saved Agent settings through the actual invocation pipeline', () => {
  it('saves an Agent model replacement while another Agent still inherits the retired model', async () => {
    const directory = await temporaryDirectory()
    seedCopilotConnection(new StoragePaths(directory).modelAccount('copilot'))
    const controller = new WorkspaceController(directory)
    controllers.push(controller)
    await controller.initialize()
    const project = (await controller.openProject(await makeRepository())).projects[0]!
    const retired = sdk.models[0]!
    const replacement = { ...retired, id: 'replacement-model', name: 'Replacement model' }
    sdk.models = [retired, replacement]
    await controller.listProviderModels({ type: 'copilot' })
    const team = structuredClone(project.team)
    team.defaults.model = retired.id
    team.members.push({
      id: 'reviewer',
      name: 'Reviewer',
      role: 'reviewer',
      prompt: 'Review independently.',
      model: null,
      plugins: [],
    })
    const save = (next: typeof team) =>
      controller.command({ type: 'save-team', projectId: project.id, team: next })
    await save(team)

    sdk.models = [replacement]
    const refreshed = await controller.listProviderModels({ type: 'copilot' })
    expect(refreshed.connection.models.map((model) => model.id)).toEqual([replacement.id])
    const updated = structuredClone(team)
    updated.members[0]!.model = replacement.id
    await save(updated)
    const settings = new SettingsStore(directory)
    expect((await settings.repository(project.id)).team).toEqual(updated)

    const invalid = { ...updated, defaults: { ...updated.defaults, model: 'not-in-catalogue' } }
    await expect(save(invalid)).rejects.toThrow(
      'Reviewer: The configured model "not-in-catalogue" is not available',
    )
    expect((await settings.repository(project.id)).team).toEqual(updated)
  })

  it('persists member overrides and sends them to SDK sessions without changing other Agents', async () => {
    const directory = join(await temporaryDirectory(), 'app-data')
    const source = await makeRepository()
    const skill = join(source, 'fixture-skill')
    await mkdir(skill)
    await writeFile(join(skill, 'SKILL.md'), 'Fixture skill instructions.')
    const providers = new ProviderStore(
      join(directory, 'providers'),
      testCredentialCipher(),
      new SettingsStore(directory),
    )
    const controller = new WorkspaceController(directory, undefined, providers)
    controllers.push(controller)
    await controller.initialize()
    const opened = await controller.openProject(source)
    const projectId = opened.activeProjectId!
    const team = structuredClone(opened.projects[0]!.team)
    const coordinator = team.members[0]!
    team.members.push({
      id: 'reviewer',
      name: 'Reviewer',
      role: 'reviewer',
      prompt: 'Review independently.',
      model: null,
      plugins: [],
    })
    const unchanged = structuredClone(team.members[1]!)
    team.plugins = [
      {
        id: 'skill',
        name: 'Fixture skill',
        type: 'skill',
        enabled: true,
        directory: 'fixture-skill',
      },
    ]
    team.defaults.plugins = ['skill']
    team.tools = { builtins: [], permissions: {} }
    const { profile } = await controller.saveProvider({
      name: 'Custom model',
      provider: {
        type: 'openai',
        baseUrl: 'https://models.example.invalid/v1',
        wireApi: 'completions',
        apiKeyEnv: 'TEST_MODEL_KEY',
      },
      environment: [{ name: 'TEST_MODEL_KEY', value: 'fixture-main-process-key' }],
    })
    coordinator.provider = { type: 'profile', id: profile.id }
    coordinator.model = 'vendor-model'
    coordinator.reasoningEffort = 'high'
    coordinator.excludedPlugins = ['skill']
    coordinator.tools = { builtins: [], disabled: ['app/project_diff'] }
    sdk.authenticated = false
    sdk.send = async () => {
      sdk.listener?.(messageEvent('Used the configured Agent settings.'))
    }
    await controller.command({ type: 'save-team', projectId, team, acknowledgePluginRisk: true })
    const created = await controller.command({
      type: 'create-discussion',
      projectId,
      title: 'Configured Agent',
    })
    const discussionId = created.discussions.find((item) => item.projectId === projectId)!.id
    const reference = join(await temporaryDirectory(), 'connection-context.txt')
    await writeFile(reference, 'Context attached to the original connection.')
    const { attachments } = await controller.importSelectedFiles(
      discussionId,
      [reference],
      'context',
    )
    await controller.command({
      type: 'set-context',
      discussionId,
      paths: [],
      attachmentIds: attachments.map(({ id }) => id),
    })
    await controller.command({
      type: 'send',
      discussionId,
      memberId: coordinator.id,
      content: 'Use this Agent configuration.',
    })
    await vi.waitFor(() => expect(sdk.configs).toHaveLength(1), { timeout: 10_000 })
    await vi.waitFor(() => expect(controller.snapshot().agentRuns).toHaveLength(0), {
      timeout: 10_000,
    })
    await vi.waitFor(
      () =>
        expect(
          controller.snapshot().discussions.find((item) => item.id === discussionId),
        ).toMatchObject({ status: 'idle', error: null }),
      { timeout: 10_000 },
    )
    expect(sdk.configs[0]).toMatchObject({
      model: 'vendor-model',
      reasoningEffort: 'high',
      skillDirectories: [],
      provider: { type: 'openai', wireApi: 'completions', apiKeyCommand: expect.any(String) },
    })
    expect(JSON.stringify(sdk.configs)).not.toContain('fixture-main-process-key')
    expect(sdk.clients[0]?.env?.TEST_MODEL_KEY).toBe('fixture-main-process-key')
    expect(sdk.configs[0]?.availableTools).not.toContain('custom:project_diff')
    expect(sdk.prompts[0]).toContain('Context attached to the original connection.')
    expect(sdk.clients[0]?.useLoggedInUser).toBe(false)
    expect(controller.snapshot().connection.authenticated).toBe(false)
    expect(controller.snapshot().projects[0]!.team.members[1]).toEqual(unchanged)
    expect(JSON.stringify(controller.snapshot())).not.toContain('fixture-main-process-key')
    await controller.shutdown()
    const restored = new WorkspaceController(directory, undefined, providers)
    controllers.push(restored)
    const loaded = await restored.initialize()
    expect(loaded.projects[0]!.team).toEqual(team)
    expect(loaded.projects[0]!.team.members[0]).toMatchObject(coordinator)
    expect(await readFile(join(skill, 'SKILL.md'), 'utf8')).toBe('Fixture skill instructions.')

    const { profile: other } = await restored.saveProvider({
      name: 'Different destination',
      provider: { type: 'openai', baseUrl: 'https://other.invalid/v1', wireApi: 'completions' },
      environment: [],
    })
    const rebound = structuredClone(team)
    rebound.members[0]!.provider = { type: 'profile', id: other.id }
    await restored.command({ type: 'save-team', projectId, team: rebound })
    const prior = restored.snapshot().discussions.find((item) => item.id === discussionId)!
    expect(prior.contextAttachments).toEqual(attachments)
    await expect(
      restored.command({
        type: 'send',
        discussionId,
        memberId: coordinator.id,
        content: 'Do not replay to this destination.',
      }),
    ).rejects.toThrow('Start a new discussion or restore the original connection')
    expect(sdk.configs).toHaveLength(1)
    expect(sdk.prompts).toHaveLength(1)
    expect(restored.snapshot().discussions.find((item) => item.id === discussionId)).toEqual({
      ...prior,
      error: expect.stringContaining('Start a new discussion or restore the original connection'),
    })

    const next = await restored.command({ type: 'create-discussion', projectId })
    const fresh = next.discussions.find(
      (item) => item.projectId === projectId && item.id !== discussionId,
    )!
    await restored.command({
      type: 'send',
      discussionId: fresh.id,
      memberId: coordinator.id,
      content: 'Start on the replacement connection.',
    })
    await vi.waitFor(
      () => {
        const state = restored.snapshot()
        expect(state.agentRuns).toHaveLength(0)
        expect(state.discussions.find((item) => item.id === fresh.id)).toMatchObject({
          error: null,
          status: 'idle',
        })
      },
      { timeout: 10_000 },
    )
    expect(sdk.configs[1]?.provider).toMatchObject({ baseUrl: 'https://other.invalid/v1' })
    expect(sdk.prompts[1]).toContain('Start on the replacement connection.')
    expect(sdk.prompts[1]).not.toContain('Use this Agent configuration.')
    expect(sdk.prompts[1]).not.toContain('Context attached to the original connection.')
  })
})
