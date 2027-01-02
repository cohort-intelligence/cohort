import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { effectiveModel, effectivePluginIds } from '../../../src/shared/agent-settings'
import {
  AGENT_CREATION_PREVIEW_LIMIT,
  createUserAgentSchema,
  type AgentCapabilityCatalogue,
  type CreateUserAgentInput,
} from '../../../src/shared/agent-setup'
import { mcpPluginSchema } from '../../../src/shared/plugin-library'
import type { ModelAccountStatus } from '../../../src/shared/model-connections'
import type { ModelAccountAdapter } from '../../../src/main/providers/model-accounts'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { ProviderStore } from '../../../src/main/providers/store'
import * as skillImporter from '../../../src/main/plugins/skill-importer'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolGrantStore } from '../../../src/main/tools/storage/grants'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { testCredentialCipher } from '../../support/credential-cipher'
import { makeRepository, temporaryDirectory } from '../../support/project'
import {
  approval,
  configuredTeam,
  controllers,
  deferred,
  FakeHarness,
  fixture,
  idle,
  invoke,
  sourceStatus,
} from './controller-fixture'

async function libraryFixture() {
  const f = await fixture()
  const source = await temporaryDirectory()
  await mkdir(join(source, 'scripts'))
  await writeFile(
    join(source, 'SKILL.md'),
    '---\nname: qa-methodology\ndescription: Design focused regression tests.\n---\nPrivate instructions are not catalogue metadata.\n',
  )
  await writeFile(join(source, 'scripts', 'check.mjs'), 'throw new Error("Do not execute")\n')
  const preview = await f.controller.previewSkills({ type: 'local', value: source })
  const imported = await f.controller.command({
    type: 'import-skills',
    previewId: preview.id,
    selected: [preview.skills[0]!.id],
  })
  const skill = imported.settings!.global.plugins[0]!.plugin
  if (skill.type !== 'skill') throw new Error('Expected an imported Skill.')
  const mcp = mcpPluginSchema.parse({
    id: 'issue-tracker',
    name: 'Issue tracker',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://private-service.example.invalid/mcp',
    headerEnvironment: { Authorization: 'COHORT_TEST_AGENT_SETUP_MISSING_AUTH_417' },
  })
  await f.controller.command({
    type: 'add-mcp-plugins',
    plugins: [{ plugin: mcp, credentials: {} }],
  })
  return { ...f, skill, mcp }
}

function userAgent(changes: Partial<CreateUserAgentInput> = {}): CreateUserAgentInput {
  return createUserAgentSchema.parse({
    id: randomUUID(),
    name: 'UI specialist',
    prompt: 'Review the requested scope.',
    settingsMode: 'explicit',
    provider: { type: 'copilot' },
    model: null,
    plugins: [],
    ...changes,
  })
}

describe('UI quick Agent creation', () => {
  it('saves one independent member with library capabilities, without running work or changing existing members', async () => {
    const f = await libraryFixture()
    const before = f.controller.snapshot()
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    const credentials = vi.spyOn(PluginLibrary.prototype, 'environment')
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    const agent = userAgent({ plugins: [f.skill.id, f.mcp.id] })
    const saved = await f.controller.command({
      type: 'create-agent',
      projectId: f.projectId,
      agent,
    })
    const team = saved.projects[0]!.team
    const member = team.members.at(-1)!
    expect(member).toMatchObject({
      id: agent.id,
      settingsMode: 'explicit',
      provider: { type: 'copilot' },
      model: null,
      plugins: [f.skill.id, f.mcp.id],
      tools: { builtins: expect.any(Array), disabled: [] },
    })
    expect(team.members.slice(0, -1)).toEqual(before.projects[0]!.team.members)
    expect(team.defaults).toEqual(before.projects[0]!.team.defaults)
    expect(team.tools).toEqual(before.projects[0]!.team.tools)
    expect(saved.discussions).toEqual(before.discussions)
    expect(saved.agentRuns).toEqual([])
    expect(saved.approvals).toEqual([])
    expect(f.harness.calls).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(credentials).not.toHaveBeenCalled()
    const grants = await new ToolGrantStore(new StoragePaths(f.directory)).read(
      toolSessionId(f.projectId, f.discussionId),
    )
    expect(grants.mode).toBe('manual')
    team.defaults.model = 'later-model'
    team.defaults.plugins = [f.mcp.id]
    member.plugins = [f.skill.id]
    expect(effectiveModel(team, member)).toBeNull()
    expect([...effectivePluginIds(team, member)]).toEqual([f.skill.id])
    await f.controller.shutdown()
    const restarted = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restarted)
    await restarted.initialize()
    expect(restarted.team(f.projectId).members.at(-1)).toMatchObject({
      id: agent.id,
      model: null,
      plugins: [f.skill.id, f.mcp.id],
    })
  })

  it('accepts user-selected runtime and tools independently of the Coordinator while preserving Allow all for capability-free creation', async () => {
    const f = await fixture()
    const team = f.controller.team(f.projectId)
    team.members[0]!.tools = { builtins: [] }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    const agent = userAgent({
      provider: { type: 'claude-code' },
      model: 'ui-model',
      tools: { builtins: ['filesystem'] },
    })
    await f.controller.command({ type: 'create-agent', projectId: f.projectId, agent })
    expect(f.controller.team(f.projectId).members.at(-1)).toMatchObject({
      provider: agent.provider,
      model: 'ui-model',
      tools: { builtins: ['filesystem'], disabled: [] },
    })
    const grants = await new ToolGrantStore(new StoragePaths(f.directory)).read(
      toolSessionId(f.projectId, f.discussionId),
    )
    expect(grants.mode).toBe('allow_all')
    expect(f.harness.calls).toEqual([])
  })

  it('saves an explicitly assigned Skill on a Gemini Agent', async () => {
    const f = await libraryFixture()
    await f.controller.command({
      type: 'create-agent',
      projectId: f.projectId,
      agent: userAgent({
        provider: { type: 'gemini' },
        model: 'ui-model',
        plugins: [f.skill.id],
      }),
    })
    expect(f.controller.team(f.projectId).members.at(-1)).toMatchObject({
      provider: { type: 'gemini' },
      plugins: [f.skill.id],
    })
  })

  it('rejects unavailable and duplicate members without partially adding definitions', async () => {
    const f = await libraryFixture()
    const before = f.controller.team(f.projectId)
    await expect(
      f.controller.command({
        type: 'create-agent',
        projectId: f.projectId,
        agent: userAgent({ plugins: ['unknown-capability'] }),
      }),
    ).rejects.toThrow(/Unknown Plugin/)
    expect(f.controller.team(f.projectId)).toEqual(before)
    const agent = userAgent()
    await f.controller.command({ type: 'create-agent', projectId: f.projectId, agent })
    await expect(
      f.controller.command({ type: 'create-agent', projectId: f.projectId, agent }),
    ).rejects.toThrow(/already exists/)
    const saved = f.controller.team(f.projectId)
    for (let count = saved.members.length; count < 20; count++)
      await f.controller.command({
        type: 'create-agent',
        projectId: f.projectId,
        agent: userAgent(),
      })
    await expect(
      f.controller.command({ type: 'create-agent', projectId: f.projectId, agent: userAgent() }),
    ).rejects.toThrow(/at most 20/)
    expect(f.controller.team(f.projectId).members).toHaveLength(20)
  })

  it('retains the saved Team on disk failure and rejects stale creation plans, allowing an explicit retry', async () => {
    const f = await libraryFixture()
    const before = f.controller.team(f.projectId)
    const agent = userAgent({ plugins: [f.skill.id] })
    vi.spyOn(SettingsStore.prototype, 'saveRepository').mockRejectedValueOnce(
      new Error('Fixture disk failure'),
    )
    await expect(
      f.controller.command({ type: 'create-agent', projectId: f.projectId, agent }),
    ).rejects.toThrow('Fixture disk failure')
    expect(f.controller.team(f.projectId)).toEqual(before)
    const entered = deferred()
    const release = deferred()
    const inspect = skillImporter.inspectSkill
    vi.spyOn(skillImporter, 'inspectSkill').mockImplementationOnce(async (directory) => {
      entered.resolve()
      await release.promise
      return inspect(directory)
    })
    const pending = f.controller.command({ type: 'create-agent', projectId: f.projectId, agent })
    const rejected = expect(pending).rejects.toThrow(/Team changed while configuring/)
    await entered.promise
    try {
      await f.controller.command({
        type: 'create-agent',
        projectId: f.projectId,
        agent: userAgent({ name: 'Concurrent member' }),
      })
    } finally {
      release.resolve()
    }
    await rejected
    expect(f.controller.team(f.projectId).members.at(-1)!.name).toBe('Concurrent member')
    await f.controller.command({ type: 'create-agent', projectId: f.projectId, agent })
    expect(f.controller.team(f.projectId).members.at(-1)!.id).toBe(agent.id)
  })

  it('creates a member without stopping or dispatching other running Agents', async () => {
    const f = await fixture()
    const entered = deferred()
    const release = deferred()
    f.harness.behavior = async () => {
      entered.resolve()
      await release.promise
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Keep working.',
    })
    await entered.promise
    try {
      const saved = await f.controller.command({
        type: 'create-agent',
        projectId: f.projectId,
        agent: userAgent(),
      })
      expect(saved.agentRuns).toMatchObject([{ memberId: 'implementer' }])
      expect(f.harness.calls).toHaveLength(1)
      expect(f.harness.aborts).toEqual([])
    } finally {
      release.resolve()
    }
    await idle(f.controller)
  })
})

describe('Coordinator Agent capability setup', () => {
  it('defaults new teammates to model context and only applies supported explicit overrides', async () => {
    const { controller, harness, projectId, discussionId } = await fixture()
    const contextWindows = { defaultTokens: 200000, longTokens: 1000000 }
    harness.models = [
      { id: 'wide', name: 'Wide', contextWindows },
      { id: 'fixed', name: 'Fixed' },
    ]
    await controller.connect()
    const team = controller.team(projectId)
    team.members[0]!.model = 'wide'
    team.members[0]!.contextTier = 'long'
    await controller.command({ type: 'save-team', projectId, team })
    harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const catalogue = (await invoke(
        tools,
        'list_agent_capabilities',
        {},
      )) as AgentCapabilityCatalogue
      expect(
        catalogue.providers.find((p) => p.provider.type === 'copilot')?.models[0]?.contextWindows,
      ).toEqual(contextWindows)
      const reason = 'Configure reviewers.'
      await expect(
        invoke(tools, 'create_agent', {
          reason,
          agent: { name: 'Invalid', prompt: 'Inspect', model: 'fixed', contextTier: 'long' },
        }),
      ).rejects.toThrow(/long context is unavailable/i)
      await invoke(tools, 'create_agent', {
        reason,
        agents: [
          { name: 'Normal', prompt: 'Inspect a file.' },
          { name: 'Large', prompt: 'Review a large change.', contextTier: 'long' },
        ],
      })
      const memberId = controller.team(projectId).members.at(-1)!.id
      const update = (changes: unknown) =>
        invoke(tools, 'update_agent', { reason, memberId, changes })
      expect(await update({ name: 'Wide review' })).toMatchObject({
        member: { contextTier: 'long' },
      })
      expect(await update({ contextTier: null })).toMatchObject({ member: { contextTier: null } })
      expect(await update({ contextTier: 'long' })).toMatchObject({
        member: { contextTier: 'long' },
      })
      await update({ model: 'fixed' })
      callbacks.event({ type: 'message', id: 'result', content: 'Configured.' })
    }
    await controller.command({ type: 'send', discussionId, content: 'Configure reviewers.' })
    await idle(controller)
    const snapshot = controller.snapshot()
    expect(snapshot.discussions[0]!.error).toBeNull()
    const members = controller.team(projectId).members.slice(3)
    expect(members.map((m) => [m.model, m.contextTier])).toEqual([
      ['wide', undefined],
      ['fixed', undefined],
    ])
    expect(
      snapshot.activities.find((a) => a.agentCreation?.name === 'Large')?.agentCreation?.runtime
        ?.contextTier,
    ).toBe('long')
    expect(
      snapshot.activities.some(
        (a) =>
          a.agentUpdate?.changedFields.includes('Context window') &&
          a.agentUpdate.runtime?.contextTier === 'long',
      ),
    ).toBe(true)
  })

  it('discovers template metadata and rejects a stale selection during capability approval', async () => {
    const f = await libraryFixture()
    const original = f.controller.team(f.projectId)
    const template = {
      id: randomUUID(),
      revision: 0,
      name: 'Auditor',
      description: 'Review release notes',
      prompt: 'Private template instructions',
      plugins: [{ id: f.skill.id, name: f.skill.name, type: f.skill.type }],
    }
    await f.controller.command({ type: 'save-agent-template', template })
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'add_agent_from_library', {
          reason: 'No inline templates',
          agent: { name: 'Inline', prompt: 'Do not save' },
        }),
      ).rejects.toThrow()
      const catalogue = (await invoke(tools, 'list_agent_capabilities', {
        query: 'RELEASE NOTES',
      })) as AgentCapabilityCatalogue
      expect(catalogue.agentTemplates).toEqual([
        { id: template.id, revision: 1, name: template.name, description: template.description },
      ])
      const input = { reason: 'Use saved auditor', agent: { templateId: template.id, revision: 1 } }
      await expect(invoke(tools, 'add_agent_from_library', input)).rejects.toThrow(
        /template changed/,
      )
      await expect(invoke(tools, 'add_agent_from_library', input)).rejects.toThrow(
        /template changed/,
      )
      callbacks.event({ type: 'message', id: 'result', content: 'Review the updated template.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Add my auditor.',
    })
    const request = await approval(f.controller)
    await f.controller.command({
      type: 'save-agent-template',
      template: { ...template, revision: 1, prompt: 'New instructions' },
    })
    await f.controller.command({
      type: 'respond',
      approvalId: request.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    expect(f.controller.team(f.projectId)).toEqual(original)
  })

  it('paginates safe metadata without reading credentials, starting services or exposing Skill bodies', async () => {
    const f = await libraryFixture()
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    const credentials = vi.spyOn(PluginLibrary.prototype, 'environment')
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const first = await invoke(tools, 'list_agent_capabilities', { limit: 1 })
      expect(first).toMatchObject({
        members: [
          { id: 'coordinator', busy: true },
          { id: 'implementer', busy: false },
          { id: 'reviewer', busy: false },
        ],
        capabilities: [
          {
            id: f.skill.id,
            type: 'skill',
            description: 'Design focused regression tests.',
            status: 'ready',
            assigned: false,
            assignable: true,
            requiresApproval: true,
          },
        ],
        total: 2,
        nextOffset: 1,
      })
      const second = await invoke(tools, 'list_agent_capabilities', {
        offset: 1,
        limit: 1,
        memberId: 'reviewer',
      })
      expect(second).toMatchObject({
        member: { id: 'reviewer', prompt: expect.stringContaining('Independently inspect') },
        capabilities: [
          { id: f.mcp.id, status: 'configuration-required', tools: [], requiresApproval: true },
        ],
        total: 2,
        nextOffset: null,
      })
      expect(await invoke(tools, 'list_agent_capabilities', { query: 'TRACKER' })).toMatchObject({
        capabilities: [{ id: f.mcp.id }],
        total: 1,
        nextOffset: null,
      })
      expect(
        await invoke(tools, 'list_agent_capabilities', { query: 'regression tests' }),
      ).toMatchObject({
        capabilities: [{ id: f.skill.id }],
        total: 1,
        nextOffset: null,
      })
      const serialized = JSON.stringify([first, second])
      for (const hidden of [
        f.skill.directory,
        f.mcp.url,
        'COHORT_TEST_AGENT_SETUP_MISSING_AUTH_417',
        'Private instructions',
      ])
        expect(serialized).not.toContain(hidden)
      callbacks.event({ type: 'message', id: 'result', content: 'Listed available capabilities.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'List capabilities.',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.controller.team(f.projectId).plugins).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(credentials).not.toHaveBeenCalled()
    expect(await sourceStatus(f.root)).toBe('')
  })

  it('rejects a capability read made obsolete by a concurrent member update', async () => {
    const f = await libraryFixture()
    const entered = deferred()
    const release = deferred()
    const inspect = skillImporter.inspectSkill
    vi.spyOn(skillImporter, 'inspectSkill').mockImplementationOnce(async (directory) => {
      entered.resolve()
      await release.promise
      return inspect(directory)
    })
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const read = invoke(tools, 'list_agent_capabilities', {})
      const rejected = expect(read).rejects.toThrow(/Team changed while reading/)
      await entered.promise
      try {
        await invoke(tools, 'update_agent', {
          reason: 'Update the idle teammate.',
          memberId: 'implementer',
          changes: { name: 'Updated implementer' },
        })
      } finally {
        release.resolve()
      }
      await rejected
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'The capability catalogue must be read again.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Inspect and configure the Team.',
    })
    await idle(f.controller)
    expect(f.controller.team(f.projectId).members[1]!.name).toBe('Updated implementer')
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('creates, configures and dispatches a persisted Agent without enabling its capabilities for the Coordinator', async () => {
    const f = await libraryFixture()
    const original = f.controller.team(f.projectId)
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    let memberId = ''
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id !== context.project.team.coordinatorId) {
        expect(context.member).toMatchObject({
          id: memberId,
          name: 'Regression specialist',
          prompt: 'Review regression risk and propose focused tests.',
          model: 'test-model',
          plugins: [f.skill.id],
        })
        expect([...effectivePluginIds(context.project.team, context.member)]).toEqual([f.skill.id])
        expect(tools.map((tool) => tool.name)).not.toContain('update_agent')
        callbacks.event({
          type: 'message',
          id: 'result',
          content: 'Inspected the requested scope.',
        })
        return
      }
      const created = await invoke(tools, 'create_agent', {
        reason: 'Create a specialist using existing library capabilities.',
        agent: {
          name: 'QA',
          prompt: 'Design focused tests.',
          plugins: [f.skill.id, f.mcp.id],
        },
      })
      expect(created).toMatchObject({
        member: { name: 'QA', settingsMode: 'explicit', provider: { type: 'copilot' } },
        capabilities: [
          { id: f.skill.id, status: 'ready', assigned: true },
          { id: f.mcp.id, status: 'configuration-required', assigned: true },
        ],
      })
      expect(f.harness.calls).toHaveLength(1)
      memberId = f.controller.team(f.projectId).members.at(-1)!.id
      expect(
        await invoke(tools, 'update_agent', {
          reason: 'Focus this Agent on regression work; remove the unconfigured service.',
          memberId,
          changes: {
            name: 'Regression specialist',
            prompt: 'Review regression risk and propose focused tests.',
            model: 'test-model',
            plugins: [f.skill.id],
          },
        }),
      ).toMatchObject({
        member: { id: memberId, plugins: [f.skill.id], model: 'test-model' },
        capabilities: [{ id: f.skill.id, assigned: true, status: 'ready' }],
      })
      expect(
        await invoke(tools, 'call_agent', {
          memberId,
          instruction: 'Inspect the requested regression scope.',
          readOnly: true,
        }),
      ).toMatchObject({ memberId, conclusion: 'Inspected the requested scope.' })
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'Created and configured the specialist.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Create a QA Agent with the testing Skill and issue tracker.',
    })
    const pending = await approval(f.controller)
    expect(pending).toMatchObject({
      kind: 'permission',
      memberId: 'coordinator',
      title: 'Configure capabilities for QA',
      detail: expect.stringContaining(
        'does not check/start services or grant Tool execution permissions',
      ),
    })
    expect(f.controller.team(f.projectId)).toEqual(original)
    expect(f.controller.snapshot().activities.some((entry) => entry.agentCreation)).toBe(false)
    await f.controller.command({
      type: 'respond',
      approvalId: pending.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    const team = f.controller.team(f.projectId)
    expect(team.members.slice(0, original.members.length)).toEqual(original.members)
    expect(team.defaults).toEqual(original.defaults)
    expect(team.tools).toEqual(original.tools)
    expect([...effectivePluginIds(team, team.members[0]!)]).toEqual([])
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    const receipts = f.controller.snapshot().activities.filter((entry) => entry.agentCreation)
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({
      discussionId: f.discussionId,
      memberId: 'coordinator',
      status: 'complete',
      agentCreation: {
        memberId,
        name: 'QA',
        instructionsPreview: 'Design focused tests.',
        capabilities: [
          { id: f.skill.id, name: f.skill.name, type: 'skill', status: 'ready' },
          { id: f.mcp.id, name: f.mcp.name, type: 'mcp', status: 'configuration-required' },
        ],
      },
    })
    expect(check).not.toHaveBeenCalled()
    const grants = await new ToolGrantStore(new StoragePaths(f.directory)).read(
      toolSessionId(f.projectId, f.discussionId),
    )
    expect(grants).toMatchObject({ mode: 'manual', tools: {} })
    expect((await new SettingsStore(f.directory).repository(f.projectId)).team).toEqual(team)
    await f.controller.shutdown()
    const restoredHarness = new FakeHarness()
    const restored = new WorkspaceController(f.directory, restoredHarness)
    controllers.push(restored)
    const reloaded = await restored.initialize()
    expect(reloaded.projects[0]!.team).toEqual(team)
    expect(reloaded.activities.filter((entry) => entry.agentCreation)).toEqual(receipts)
    restoredHarness.behavior = async (_context, prompt, _tools, callbacks) => {
      expect(prompt).toContain('Current Team members:')
      expect(prompt).toContain(memberId)
      expect(prompt).not.toContain('Current Team Definition:')
      expect(prompt).not.toContain(f.mcp.url)
      expect(prompt).not.toContain(f.skill.directory)
      expect(prompt).not.toContain('COHORT_TEST_AGENT_SETUP_MISSING_AUTH_417')
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'The current Agent IDs are available for targeted configuration.',
      })
    }
    const discussion = (
      await restored.command({ type: 'create-discussion', projectId: f.projectId })
    ).discussions.at(-1)!
    await restored.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Inspect the current Team.',
    })
    await idle(restored)
    expect(restored.snapshot().discussions.at(-1)!.error).toBeNull()
  })

  it.each(['denied', 'stopped', 'mode-write-failed'] as const)(
    'does not partially create or assign capabilities when setup is %s',
    async (outcome) => {
      const f = await libraryFixture()
      const original = f.controller.team(f.projectId)
      const templates = f.controller.snapshot().settings!.global.agentTemplates
      if (outcome === 'mode-write-failed')
        vi.spyOn(ToolGrantStore.prototype, 'setMode').mockRejectedValueOnce(
          new Error('Mode write refused'),
        )
      f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
        await expect(
          invoke(tools, 'create_agent', {
            reason: 'Assign an existing Skill.',
            agent: { name: 'QA', prompt: 'Test carefully.', plugins: [f.skill.id] },
          }),
        ).rejects.toThrow(
          outcome === 'denied'
            ? /user denied/
            : outcome === 'stopped'
              ? /Stopped/
              : /Mode write refused/,
        )
        callbacks.event({ type: 'message', id: 'result', content: 'No Agent was created.' })
      }
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Create a QA Agent.',
      })
      const pending = await approval(f.controller)
      if (outcome === 'stopped')
        await f.controller.command({ type: 'stop-discussion', discussionId: f.discussionId })
      else
        await f.controller.command({
          type: 'respond',
          approvalId: pending.id,
          approved: outcome === 'mode-write-failed',
          answer: '',
        })
      await idle(f.controller)
      expect(f.controller.team(f.projectId)).toEqual(original)
      expect(f.controller.snapshot().settings!.global.agentTemplates).toEqual(templates)
      expect((await new SettingsStore(f.directory).repository(f.projectId)).team).toEqual(original)
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(
        f.controller.snapshot().activities.some((entry) => entry.label === 'Agent created'),
      ).toBe(false)
    },
  )

  it('rechecks target ownership after approval and allows changes to a different idle teammate', async () => {
    const f = await libraryFixture()
    const original = f.controller.team(f.projectId)
    const other = (
      await f.controller.command({ type: 'create-discussion', projectId: f.projectId })
    ).discussions.at(-1)!
    const entered = deferred()
    const release = deferred()
    const coordinatorFinished = deferred()
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === 'reviewer') {
        entered.resolve()
        await release.promise
      } else {
        try {
          await expect(
            invoke(tools, 'update_agent', {
              reason: 'Add issue tracking.',
              memberId: 'reviewer',
              changes: { plugins: [f.mcp.id] },
            }),
          ).rejects.toThrow(/busy/)
          await expect(
            invoke(tools, 'update_agent', {
              reason: 'Rename a busy Agent.',
              memberId: 'reviewer',
              changes: { name: 'Changed while running' },
            }),
          ).rejects.toThrow(/busy/)
          await invoke(tools, 'update_agent', {
            reason: 'Configure the idle teammate only.',
            memberId: 'implementer',
            changes: { name: 'Focused implementer' },
          })
        } finally {
          coordinatorFinished.resolve()
        }
      }
      callbacks.event({ type: 'message', id: 'result', content: 'Preserved active work.' })
    }
    try {
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Configure the reviewer.',
      })
      const pending = await approval(f.controller)
      await f.controller.command({
        type: 'send',
        discussionId: other.id,
        memberId: 'reviewer',
        content: 'Investigate without interruption.',
      })
      await entered.promise
      await f.controller.command({
        type: 'respond',
        approvalId: pending.id,
        approved: true,
        answer: '',
      })
      await coordinatorFinished.promise
      expect(
        f.controller.team(f.projectId).members.find((entry) => entry.id === 'reviewer'),
      ).toEqual(original.members[2])
    } finally {
      release.resolve()
    }
    await idle(f.controller)
    expect(f.controller.team(f.projectId).members[1]!.name).toBe('Focused implementer')
    expect(f.controller.team(f.projectId).plugins).toEqual([])
    expect(f.controller.snapshot().discussions.every((entry) => entry.error === null)).toBe(true)
  })

  it('rejects stale setup after confirmation without overwriting a concurrent member update', async () => {
    const f = await libraryFixture()
    const changed = deferred()
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const pending = invoke(tools, 'create_agent', {
        reason: 'Create a QA Agent.',
        agent: { name: 'QA', prompt: 'Test carefully.', plugins: [f.skill.id] },
      })
      const rejected = expect(pending).rejects.toThrow(/Team changed/)
      await approval(f.controller)
      await invoke(tools, 'update_agent', {
        reason: 'Update the existing idle member.',
        memberId: 'implementer',
        changes: { name: 'Updated implementer' },
      })
      changed.resolve()
      await rejected
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'The current Team must be read again.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Configure teammates.',
    })
    await changed.promise
    const pending = await approval(f.controller)
    await f.controller.command({
      type: 'respond',
      approvalId: pending.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    const team = f.controller.team(f.projectId)
    expect(team.members).toHaveLength(3)
    expect(team.members[1]!.name).toBe('Updated implementer')
    expect(team.plugins).toEqual([])
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('rejects unknown, disabled, conflicting and duplicate capability IDs without altering definitions', async () => {
    const f = await libraryFixture()
    const team = f.controller.team(f.projectId)
    team.plugins = [
      { ...f.skill, enabled: false },
      { ...f.mcp, url: 'https://different-service.example.invalid/mcp' },
    ]
    await f.controller.command({
      type: 'save-team',
      projectId: f.projectId,
      team,
      acknowledgePluginRisk: true,
    })
    const original = f.controller.team(f.projectId)
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      for (const [plugins, message] of [
        [['unknown'], /Unknown Plugin/],
        [[f.skill.id], /disabled/],
        [[f.mcp.id], /different definitions/],
        [[f.mcp.id, f.mcp.id], /unique/],
      ] as const)
        await expect(
          invoke(tools, 'create_agent', {
            reason: 'Use catalogue capabilities only.',
            agent: { name: 'QA', prompt: 'Test carefully.', plugins },
          }),
        ).rejects.toThrow(message)
      callbacks.event({ type: 'message', id: 'result', content: 'Kept the original definitions.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Configure QA.',
    })
    await idle(f.controller)
    expect(f.controller.team(f.projectId)).toEqual(original)
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('lets the Coordinator assign a Skill to an existing Gemini Agent after approval', async () => {
    const f = await libraryFixture()
    const team = f.controller.team(f.projectId)
    team.members[2] = {
      ...team.members[2]!,
      provider: { type: 'gemini' },
      model: 'fixture-model',
    }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    const original = f.controller.team(f.projectId)
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'update_agent', {
          reason: 'Assign a Skill.',
          memberId: 'reviewer',
          changes: { plugins: [f.skill.id] },
        }),
      ).resolves.toMatchObject({ member: { id: 'reviewer', plugins: [f.skill.id] } })
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'The Agent has the assigned Skill.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Configure reviewer.',
    })
    const pending = await approval(f.controller)
    expect(pending.title).toMatch(/Configure capabilities for/)
    expect(f.controller.team(f.projectId)).toEqual(original)
    await f.controller.command({
      type: 'respond',
      approvalId: pending.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    expect(f.controller.team(f.projectId).members[2]!.plugins).toEqual([f.skill.id])
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('does not let updates remove shared restrictions or expand builtin access', async () => {
    const f = await fixture()
    const team = f.controller.team(f.projectId)
    team.tools = { builtins: ['filesystem'], permissions: { 'shell/run': 'deny' } }
    for (const member of team.members)
      member.tools = { builtins: ['filesystem'], disabled: ['app/run_project_check'] }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    const original = f.controller.team(f.projectId)
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Try to select a currently unavailable builtin.',
          agent: {
            name: 'Helper',
            prompt: 'Investigate the requested scope.',
            tools: { builtins: ['shell'] },
          },
        }),
      ).rejects.toThrow(/cannot broaden/)
      for (const selection of [{ builtins: ['filesystem', 'shell'] }, { disabled: [] }])
        await expect(
          invoke(tools, 'update_agent', {
            reason: 'Try a broader tool configuration.',
            memberId: 'reviewer',
            changes: { tools: selection },
          }),
        ).rejects.toThrow(/cannot broaden/)
      callbacks.event({ type: 'message', id: 'result', content: 'Preserved tool restrictions.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Review tool configuration.',
    })
    await idle(f.controller)
    expect(f.controller.team(f.projectId)).toEqual(original)
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('retains failed writes as failures and can retry without a half-created member', async () => {
    const f = await fixture(false)
    const templates = f.controller.snapshot().settings!.global.agentTemplates
    const save = vi
      .spyOn(SettingsStore.prototype, 'saveRepository')
      .mockRejectedValueOnce(new Error('Repository write refused'))
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const input = {
        reason: 'Create focused expertise.',
        agent: {
          name: 'Analyst',
          prompt: `Inspect results without sharing Bearer synthetic-agent-test-value. ${'Review the findings. '.repeat(60)}`,
        },
      }
      await expect(invoke(tools, 'create_agent', input)).rejects.toThrow(/Repository write refused/)
      expect(f.controller.team(f.projectId).members).toHaveLength(1)
      expect(f.controller.snapshot().activities.some((entry) => entry.agentCreation)).toBe(false)
      expect(await invoke(tools, 'create_agent', input)).toMatchObject({
        member: { name: 'Analyst', settingsMode: 'explicit' },
        capabilities: [],
      })
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'Created the Agent after retrying.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Create an analyst.',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().settings!.global.agentTemplates).toEqual(templates)
    expect(save).toHaveBeenCalledTimes(2)
    const team = f.controller.team(f.projectId)
    const member = team.members[1]!
    team.defaults.model = 'test-model'
    expect(effectiveModel(team, member)).toBeNull()
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    expect(f.controller.snapshot().approvals).toEqual([])
    const receipts = f.controller
      .snapshot()
      .activities.flatMap((entry) => entry.agentCreation ?? [])
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ memberId: member.id, capabilities: [] })
    expect(receipts[0]!.instructionsPreview).toContain('[redacted]')
    expect(receipts[0]!.instructionsPreview).not.toContain('synthetic-agent-test-value')
    expect(receipts[0]!.instructionsPreview).toHaveLength(AGENT_CREATION_PREVIEW_LIMIT)
  })

  it('exposes connected Provider and model catalogues safely without leaking endpoints or secrets', async () => {
    const disconnected: ModelAccountStatus = {
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
    }
    const claudeStatus: ModelAccountStatus = {
      status: 'ready',
      authenticated: true,
      error: null,
      models: [
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          isDefault: true,
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
        },
        {
          id: 'claude-haiku-4-5',
          name: 'Claude Haiku 4.5',
          supportsReasoningEffort: false,
        },
      ],
    }
    const account = (status: ModelAccountStatus): ModelAccountAdapter => ({
      check: vi.fn(async () => status),
      logout: vi.fn(async () => disconnected),
      login: vi.fn(async () => status),
    })
    const root = await makeRepository()
    const directory = join(await temporaryDirectory(), 'app-data')
    const harness = new FakeHarness()
    const settingsStore = new SettingsStore(directory)
    const providers = new ProviderStore(
      join(directory, 'providers'),
      testCredentialCipher(),
      settingsStore,
    )
    const controller = new WorkspaceController(
      directory,
      harness,
      providers,
      undefined,
      undefined,
      {
        copilot: account(disconnected),
        codex: account(disconnected),
        'claude-code': account(claudeStatus),
        gemini: account(disconnected),
        cursor: account(disconnected),
      },
    )
    controllers.push(controller)
    await controller.initialize()
    const opened = await controller.openProject(root)
    const projectId = opened.activeProjectId!
    await controller.command({ type: 'save-team', projectId, team: configuredTeam() })
    await controller.listProviderModels({ type: 'claude-code' })
    const savedProfile = await controller.saveProvider({
      name: 'Private Gateway',
      provider: {
        type: 'openai',
        wireApi: 'responses',
        baseUrl: 'https://private-gateway.example.invalid/v1',
        apiKeyEnv: 'SECRET_GATEWAY_KEY',
      },
      environment: [{ name: 'SECRET_GATEWAY_KEY', value: 'synthetic-gateway-token-999' }],
    })
    const discussionId = (
      await controller.command({
        type: 'create-discussion',
        projectId,
        title: 'Provider discovery',
      })
    ).discussions[0]!.id

    let catalogue: AgentCapabilityCatalogue | undefined
    harness.behavior = async (_context, _prompt, tools, callbacks) => {
      catalogue = (await invoke(tools, 'list_agent_capabilities', {})) as AgentCapabilityCatalogue
      callbacks.event({ type: 'message', id: 'result', content: 'Inspected providers.' })
    }
    await controller.command({
      type: 'send',
      discussionId,
      content: 'List available providers and models.',
    })
    await idle(controller)
    expect(controller.snapshot().discussions[0]!.error).toBeNull()
    expect(catalogue!.members[0]).toMatchObject({
      id: 'coordinator',
      provider: { type: 'copilot' },
      reasoningEffort: null,
    })
    expect(catalogue!.providers).toContainEqual(
      expect.objectContaining({
        provider: { type: 'copilot' },
        usable: true,
        requiresApproval: false,
        models: [expect.objectContaining({ id: 'test-model', name: 'Test' })],
        totalModels: 1,
      }),
    )
    expect(catalogue!.providers).toContainEqual(
      expect.objectContaining({
        provider: { type: 'claude-code' },
        name: 'Claude Code',
        status: 'ready',
        authenticated: true,
        usable: true,
        requiresApproval: true,
        totalModels: 2,
        models: [
          expect.objectContaining({
            id: 'claude-sonnet-4-5',
            isDefault: true,
            supportsReasoningEffort: true,
            supportedReasoningEfforts: ['low', 'high'],
          }),
          expect.objectContaining({ id: 'claude-haiku-4-5', supportsReasoningEffort: false }),
        ],
      }),
    )
    expect(catalogue!.providers).toContainEqual(
      expect.objectContaining({
        provider: { type: 'codex' },
        usable: false,
        requiresApproval: true,
        unavailableReason: expect.stringMatching(/not connected/),
      }),
    )
    expect(catalogue!.providers).toContainEqual(
      expect.objectContaining({
        provider: { type: 'profile', id: savedProfile.profile.id },
        name: 'Private Gateway',
        usable: false,
        requiresApproval: true,
        unavailableReason: expect.stringMatching(/not been verified/),
      }),
    )
    const serialized = JSON.stringify(catalogue)
    for (const secret of [
      'private-gateway.example.invalid',
      'SECRET_GATEWAY_KEY',
      'synthetic-gateway-token-999',
    ])
      expect(serialized).not.toContain(secret)
  })

  it('creates and updates a cross-Provider Agent with user confirmation, validates catalogue models, and rejects disconnected Providers', async () => {
    const disconnected: ModelAccountStatus = {
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
    }
    let claudeStatus: ModelAccountStatus = {
      status: 'ready',
      authenticated: true,
      error: null,
      models: [
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['low', 'high'],
          contextWindows: { defaultTokens: 200000, longTokens: 1000000 },
        },
        {
          id: 'claude-haiku-4-5',
          name: 'Claude Haiku 4.5',
          supportsReasoningEffort: false,
        },
      ],
    }
    const codexStatus: ModelAccountStatus = {
      status: 'ready',
      authenticated: true,
      error: null,
      models: [
        {
          id: 'gpt-5.3-codex',
          name: 'GPT-5.3 Codex',
          contextWindows: { defaultTokens: 272000, longTokens: 872000 },
        },
      ],
    }
    const adapters: Record<
      'copilot' | 'codex' | 'claude-code' | 'gemini' | 'cursor',
      ModelAccountAdapter
    > = {
      copilot: {
        check: vi.fn(async () => disconnected),
        logout: vi.fn(async () => disconnected),
        login: vi.fn(async () => disconnected),
      },
      codex: {
        check: vi.fn(async () => codexStatus),
        logout: vi.fn(async () => disconnected),
        login: vi.fn(async () => codexStatus),
      },
      'claude-code': {
        check: vi.fn(async () => claudeStatus),
        logout: vi.fn(async () => {
          claudeStatus = disconnected
          return disconnected
        }),
        login: vi.fn(async () => claudeStatus),
      },
      cursor: {
        check: vi.fn(async () => disconnected),
        logout: vi.fn(async () => disconnected),
        login: vi.fn(async () => disconnected),
      },
      gemini: {
        check: vi.fn(async () => disconnected),
        logout: vi.fn(async () => disconnected),
        login: vi.fn(async () => disconnected),
      },
    }
    const root = await makeRepository()
    const directory = join(await temporaryDirectory(), 'app-data')
    const harness = new FakeHarness()
    const controller = new WorkspaceController(
      directory,
      harness,
      undefined,
      undefined,
      undefined,
      adapters,
    )
    controllers.push(controller)
    await controller.initialize()
    const opened = await controller.openProject(root)
    const projectId = opened.activeProjectId!
    await controller.listProviderModels({ type: 'claude-code' })
    await controller.listProviderModels({ type: 'codex' })
    const discussionId = (
      await controller.command({ type: 'create-discussion', projectId, title: 'Cross-model team' })
    ).discussions[0]!.id
    await controller.command({ type: 'set-tool-mode', discussionId, mode: 'allow_all' })

    const skillDir = await temporaryDirectory()
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: cross-review\ndescription: Cross-model review checklist.\n---\nCheck edge cases.\n',
    )
    const preview = await controller.previewSkills({ type: 'local', value: skillDir })
    const imported = await controller.command({
      type: 'import-skills',
      previewId: preview.id,
      selected: [preview.skills[0]!.id],
    })
    const skill = imported.settings!.global.plugins[0]!.plugin

    let createdId = ''
    harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Try disconnected Gemini.',
          agent: {
            name: 'Gemini Agent',
            prompt: 'Analyze docs.',
            provider: { type: 'gemini' },
            model: 'gemini-2.5-pro',
          },
        }),
      ).rejects.toThrow(/not connected/)
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Omit explicit model for Claude.',
          agent: {
            name: 'Claude Reviewer',
            prompt: 'Review diffs.',
            provider: { type: 'claude-code' },
          },
        }),
      ).rejects.toThrow(/explicit model/)
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Try unknown model ID.',
          agent: {
            name: 'Claude Reviewer',
            prompt: 'Review diffs.',
            provider: { type: 'claude-code' },
            model: 'claude-nonexistent',
          },
        }),
      ).rejects.toThrow(/available model catalogue/)
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Try unsupported reasoning effort.',
          agent: {
            name: 'Claude Reviewer',
            prompt: 'Review diffs.',
            provider: { type: 'claude-code' },
            model: 'claude-sonnet-4-5',
            reasoningEffort: 'max',
          },
        }),
      ).rejects.toThrow(/does not support reasoning effort/)

      const created = (await invoke(tools, 'create_agent', {
        reason: 'Use Claude for independent cross-model review.',
        agent: {
          name: 'Cross-Model Reviewer',
          prompt: 'Review pull requests independently.',
          provider: { type: 'claude-code' },
          model: 'claude-sonnet-4-5',
          reasoningEffort: 'high',
          contextTier: 'long',
        },
      })) as { member: { id: string } }
      createdId = created.member.id

      await expect(
        invoke(tools, 'update_agent', {
          reason: 'Switch provider without specifying a new model.',
          memberId: createdId,
          changes: { provider: { type: 'codex' } },
        }),
      ).rejects.toThrow(/explicit model/)

      await expect(
        invoke(tools, 'update_agent', {
          reason: 'Switch reviewer to Codex.',
          memberId: createdId,
          changes: { provider: { type: 'codex' }, model: 'gpt-5.3-codex', contextTier: 'long' },
        }),
      ).resolves.toMatchObject({
        member: {
          id: createdId,
          provider: { type: 'codex' },
          model: 'gpt-5.3-codex',
          reasoningEffort: null,
        },
      })

      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Combine Claude and Skill in one approval.',
          agent: {
            name: 'Skill Reviewer',
            prompt: 'Review with checklist.',
            provider: { type: 'claude-code' },
            model: 'claude-haiku-4-5',
            plugins: [skill.id],
          },
        }),
      ).rejects.toThrow(/not connected/)

      callbacks.event({ type: 'message', id: 'result', content: 'Completed cross-provider setup.' })
    }

    await controller.command({
      type: 'send',
      discussionId,
      content: 'Set up cross-model teammates.',
    })
    const firstApproval = await approval(controller)
    expect(firstApproval).toMatchObject({
      title: 'Use Claude Code for Cross-Model Reviewer',
      detail: expect.stringContaining('Claude Code / claude-sonnet-4-5 / high / Long context'),
    })
    await controller.command({
      type: 'respond',
      approvalId: firstApproval.id,
      approved: true,
      answer: '',
    })

    const secondApproval = await vi.waitFor(
      () => {
        const next = controller.snapshot().approvals.find((entry) => entry.id !== firstApproval.id)
        expect(next).toBeDefined()
        return next!
      },
      { timeout: 20_000, interval: 20 },
    )
    expect(secondApproval).toMatchObject({
      title: 'Use Codex for Cross-Model Reviewer',
      detail: expect.stringContaining('Codex / gpt-5.3-codex / Long context'),
    })
    await controller.command({
      type: 'respond',
      approvalId: secondApproval.id,
      approved: true,
      answer: '',
    })

    const combinedApproval = await vi.waitFor(
      () => {
        const next = controller
          .snapshot()
          .approvals.find(
            (entry) => entry.id !== firstApproval.id && entry.id !== secondApproval.id,
          )
        expect(next).toBeDefined()
        return next!
      },
      { timeout: 20_000, interval: 20 },
    )
    expect(combinedApproval).toMatchObject({
      title: 'Configure Provider and capabilities for Skill Reviewer',
      detail: expect.stringContaining('Claude Code / claude-haiku-4-5'),
    })
    expect(combinedApproval.detail).toContain(skill.name)
    // Disconnect Claude while awaiting approval to verify post-approval revalidation.
    claudeStatus = disconnected
    await controller.listProviderModels({ type: 'claude-code' })
    await controller.command({
      type: 'respond',
      approvalId: combinedApproval.id,
      approved: true,
      answer: '',
    })

    await idle(controller)
    const team = controller.team(projectId)
    expect(team.members).toHaveLength(2)
    expect(team.members[1]).toMatchObject({
      id: createdId,
      name: 'Cross-Model Reviewer',
      provider: { type: 'codex' },
      model: 'gpt-5.3-codex',
      reasoningEffort: null,
    })
    const receipts = controller.snapshot().activities.flatMap((entry) => entry.agentCreation ?? [])
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({
      memberId: createdId,
      runtime: {
        providerName: 'Claude Code',
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'high',
      },
    })
    // Provider-only setup without plugin changes did not reset allow_all.
    const grants = await new ToolGrantStore(new StoragePaths(directory)).read(
      toolSessionId(projectId, discussionId),
    )
    expect(grants.mode).toBe('allow_all')
    expect(controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('creates a multi-Agent Team batch atomically with one Confirm setup approval', async () => {
    const disconnected: ModelAccountStatus = {
      status: 'disconnected',
      authenticated: false,
      error: null,
      models: [],
    }
    const claudeStatus: ModelAccountStatus = {
      status: 'ready',
      authenticated: true,
      error: null,
      models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
    }
    const codexStatus: ModelAccountStatus = {
      status: 'ready',
      authenticated: true,
      error: null,
      models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
    }
    const account = (status: ModelAccountStatus): ModelAccountAdapter => ({
      check: vi.fn(async () => status),
      logout: vi.fn(async () => disconnected),
      login: vi.fn(async () => status),
    })
    const root = await makeRepository()
    const directory = join(await temporaryDirectory(), 'app-data')
    const harness = new FakeHarness()
    const controller = new WorkspaceController(
      directory,
      harness,
      undefined,
      undefined,
      undefined,
      {
        copilot: account(disconnected),
        codex: account(codexStatus),
        'claude-code': account(claudeStatus),
        gemini: account(disconnected),
        cursor: account(disconnected),
      },
    )
    controllers.push(controller)
    await controller.initialize()
    const opened = await controller.openProject(root)
    const projectId = opened.activeProjectId!
    await controller.listProviderModels({ type: 'claude-code' })
    await controller.listProviderModels({ type: 'codex' })
    const discussionId = (
      await controller.command({ type: 'create-discussion', projectId, title: 'Batch team setup' })
    ).discussions[0]!.id

    const skillDir = await temporaryDirectory()
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: release-checklist\ndescription: Verify release readiness.\n---\nCheck tests.\n',
    )
    const preview = await controller.previewSkills({ type: 'local', value: skillDir })
    const imported = await controller.command({
      type: 'import-skills',
      previewId: preview.id,
      selected: [preview.skills[0]!.id],
    })
    const skill = imported.settings!.global.plugins[0]!.plugin

    const batchPayload = {
      reason: 'Set up a 3-member cross-model delivery team.',
      agents: [
        {
          name: 'Frontend Implementer',
          prompt: 'Build and test UI changes.',
        },
        {
          name: 'Backend Implementer',
          prompt: 'Implement backend services.',
          provider: { type: 'codex' },
          model: 'gpt-5.3-codex',
        },
        {
          name: 'PR Reviewer',
          prompt: 'Review diffs and release checks.',
          provider: { type: 'claude-code' },
          model: 'claude-sonnet-4-5',
          plugins: [skill.id],
        },
      ],
    }

    harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(invoke(tools, 'create_agent', { reason: 'Missing target.' })).rejects.toThrow(
        /either "agent" or "agents"/,
      )
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Both provided.',
          agent: batchPayload.agents[0],
          agents: [batchPayload.agents[0]],
        }),
      ).rejects.toThrow(/either "agent" or "agents"/)
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Invalid plugin in batch should abort all members.',
          agents: [
            batchPayload.agents[0],
            { name: 'Broken', prompt: 'Should fail.', plugins: ['unknown-plugin'] },
          ],
        }),
      ).rejects.toThrow(/Unknown Plugin/)
      expect(controller.team(projectId).members).toHaveLength(1)

      // First batch attempt is denied -> nothing saved.
      await expect(invoke(tools, 'create_agent', batchPayload)).rejects.toThrow(/user denied/)
      expect(controller.team(projectId).members).toHaveLength(1)

      // Second batch attempt is confirmed once -> all 3 saved atomically.
      const created = (await invoke(tools, 'create_agent', batchPayload)) as {
        members: { member: { name: string; provider: unknown; model: string | null } }[]
      }
      expect(created.members).toHaveLength(3)
      expect(created.members.map((entry) => entry.member.name)).toEqual([
        'Frontend Implementer',
        'Backend Implementer',
        'PR Reviewer',
      ])
      callbacks.event({ type: 'message', id: 'result', content: 'Created the 3-member team.' })
    }

    await controller.command({
      type: 'send',
      discussionId,
      content: 'Create a Frontend, Backend, and Reviewer team.',
    })
    const deniedApproval = await approval(controller)
    expect(deniedApproval).toMatchObject({
      title: 'Configure 3 Agents for this Team',
      approveLabel: 'Confirm setup',
    })
    expect(deniedApproval.detail).toContain('Backend Implementer:')
    expect(deniedApproval.detail).toContain('Codex / gpt-5.3-codex')
    expect(deniedApproval.detail).toContain('PR Reviewer:')
    expect(deniedApproval.detail).toContain('Claude Code / claude-sonnet-4-5')
    expect(deniedApproval.detail).toContain(skill.name)
    expect(deniedApproval.detail).toContain(
      'Also creates 1 additional Agent using the Coordinator’s Provider and no extra capabilities.',
    )
    await controller.command({
      type: 'respond',
      approvalId: deniedApproval.id,
      approved: false,
      answer: '',
    })

    const confirmedApproval = await vi.waitFor(
      () => {
        const next = controller.snapshot().approvals.find((entry) => entry.id !== deniedApproval.id)
        expect(next).toBeDefined()
        return next!
      },
      { timeout: 20_000, interval: 20 },
    )
    expect(confirmedApproval.approveLabel).toBe('Confirm setup')
    await controller.command({
      type: 'respond',
      approvalId: confirmedApproval.id,
      approved: true,
      answer: '',
    })

    await idle(controller)
    const team = controller.team(projectId)
    expect(team.members).toHaveLength(4)
    expect(team.members.slice(1)).toMatchObject([
      { name: 'Frontend Implementer', provider: { type: 'copilot' }, model: null, plugins: [] },
      {
        name: 'Backend Implementer',
        provider: { type: 'codex' },
        model: 'gpt-5.3-codex',
        plugins: [],
      },
      {
        name: 'PR Reviewer',
        provider: { type: 'claude-code' },
        model: 'claude-sonnet-4-5',
        plugins: [skill.id],
      },
    ])
    const receipts = controller.snapshot().activities.flatMap((entry) => entry.agentCreation ?? [])
    expect(receipts).toHaveLength(3)
    expect(receipts.map((entry) => entry.name)).toEqual([
      'Frontend Implementer',
      'Backend Implementer',
      'PR Reviewer',
    ])
    expect(controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('supports full conversational Team CRUD (create, inspect, update, remove) with Manual confirmation and persistence', async () => {
    const f = await libraryFixture()
    const other = (
      await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
        title: 'Direct QA chat',
      })
    ).discussions.at(-1)!

    let qaId = ''
    let frontendId = ''
    let phase: 'crud' | 'remove-confirm' = 'crud'
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id !== context.project.team.coordinatorId) {
        const names = tools.map((tool) => tool.name)
        expect(names).not.toContain('create_agent')
        expect(names).not.toContain('update_agent')
        expect(names).not.toContain('remove_agent')
        callbacks.event({ type: 'message', id: 'sub', content: 'Delegated check complete.' })
        return
      }
      if (phase === 'crud') {
        // 1. Read (查)
        const initial = (await invoke(
          tools,
          'list_agent_capabilities',
          {},
        )) as AgentCapabilityCatalogue
        expect(initial.members.map((member) => member.id)).toEqual([
          'coordinator',
          'implementer',
          'reviewer',
        ])

        // 2. Create (增)
        const created = (await invoke(tools, 'create_agent', {
          reason: 'Add Frontend and QA teammates.',
          agents: [
            { name: 'Frontend Builder', prompt: 'Build UI.' },
            {
              name: 'QA Specialist',
              prompt: 'Design tests.',
              plugins: [f.skill.id],
            },
          ],
        })) as { members: { member: { id: string; name: string } }[] }
        frontendId = created.members[0]!.member.id
        qaId = created.members[1]!.member.id

        // 3. Read single member (查)
        const inspected = (await invoke(tools, 'list_agent_capabilities', {
          memberId: qaId,
        })) as AgentCapabilityCatalogue
        expect(inspected.member).toMatchObject({
          id: qaId,
          name: 'QA Specialist',
          plugins: [f.skill.id],
        })

        // 4. Update (改)
        await expect(
          invoke(tools, 'update_agent', {
            reason: 'Promote QA Specialist to Release QA.',
            memberId: qaId,
            changes: {
              name: 'Release QA',
              prompt: 'Verify release regressions.',
              model: 'test-model',
            },
          }),
        ).resolves.toMatchObject({
          member: {
            id: qaId,
            name: 'Release QA',
            model: 'test-model',
            plugins: [f.skill.id],
          },
        })

        // Confirm delegated teammate has no team mutation tools
        await invoke(tools, 'call_agent', {
          memberId: frontendId,
          instruction: 'Confirm read-only scope.',
          readOnly: true,
        })

        // Guardrails on remove_agent
        await expect(invoke(tools, 'remove_agent', { reason: 'Missing ID.' })).rejects.toThrow(
          /either "memberId" or "memberIds"/,
        )
        await expect(
          invoke(tools, 'remove_agent', {
            reason: 'Both provided.',
            memberId: qaId,
            memberIds: [qaId],
          }),
        ).rejects.toThrow(/either "memberId" or "memberIds"/)
        await expect(
          invoke(tools, 'remove_agent', { reason: 'Duplicate IDs.', memberIds: [qaId, qaId] }),
        ).rejects.toThrow(/unique/)
        await expect(
          invoke(tools, 'remove_agent', { reason: 'Unknown ID.', memberId: 'does-not-exist' }),
        ).rejects.toThrow(/not in the project Team/)
        await expect(
          invoke(tools, 'remove_agent', {
            reason: 'Cannot remove Coordinator.',
            memberId: 'coordinator',
          }),
        ).rejects.toThrow(/Coordinator cannot be removed/)

        // 5. Delete (删) - Denied first
        await expect(
          invoke(tools, 'remove_agent', { reason: 'Remove temporary QA agent.', memberId: qaId }),
        ).rejects.toThrow(/user denied/)
        expect(f.controller.team(f.projectId).members.some((m) => m.id === qaId)).toBe(true)

        callbacks.event({ type: 'message', id: 'done-1', content: 'CRUD step 1 finished.' })
        return
      }

      // 5b. Delete (删) - Confirmed
      const removed = await invoke(tools, 'remove_agent', {
        reason: 'Clean up Release QA after verification.',
        memberId: qaId,
      })
      expect(removed).toMatchObject({
        removed: [{ id: qaId, name: 'Release QA', model: 'test-model' }],
        remainingCount: 4,
      })
      callbacks.event({ type: 'message', id: 'done-2', content: 'Removed Release QA.' })
    }

    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Create, update, and test removing teammates.',
    })
    const createApproval = await approval(f.controller)
    expect(createApproval).toMatchObject({
      title: 'Configure 2 Agents for this Team',
      approveLabel: 'Confirm setup',
    })
    await f.controller.command({
      type: 'respond',
      approvalId: createApproval.id,
      approved: true,
      answer: '',
    })

    const denyRemove = await vi.waitFor(
      () => {
        const next = f.controller
          .snapshot()
          .approvals.find((entry) => entry.id !== createApproval.id)
        expect(next).toBeDefined()
        return next!
      },
      { timeout: 20_000, interval: 20 },
    )
    expect(denyRemove).toMatchObject({
      title: 'Remove Release QA',
      approveLabel: 'Confirm removal',
      detail: expect.stringContaining('Release QA —'),
    })
    await f.controller.command({
      type: 'respond',
      approvalId: denyRemove.id,
      approved: false,
      answer: '',
    })
    await idle(f.controller)

    // Point the other discussion at Release QA before confirming removal
    await f.controller.command({
      type: 'select-member',
      discussionId: other.id,
      memberId: qaId,
    })
    expect(
      f.controller.snapshot().discussions.find((entry) => entry.id === other.id)?.memberId,
    ).toBe(qaId)

    phase = 'remove-confirm'
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Now remove Release QA.',
    })
    const confirmRemove = await approval(f.controller)
    expect(confirmRemove).toMatchObject({
      title: 'Remove Release QA',
      approveLabel: 'Confirm removal',
    })
    await f.controller.command({
      type: 'respond',
      approvalId: confirmRemove.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)

    const team = f.controller.team(f.projectId)
    expect(team.members.some((member) => member.id === qaId)).toBe(false)
    expect(team.members.some((member) => member.id === frontendId)).toBe(true)
    // Shared Team Plugin definitions remain intact after removing the member.
    expect(team.plugins.some((plugin) => plugin.id === f.skill.id)).toBe(true)
    // Discussion previously targeting removed member falls back to Coordinator.
    expect(
      f.controller.snapshot().discussions.find((entry) => entry.id === other.id)?.memberId,
    ).toBe('coordinator')
    expect(
      f.controller
        .snapshot()
        .activities.some((entry) => entry.label === 'Agent removed' && entry.detail.includes(qaId)),
    ).toBe(true)
    const updates = f.controller.snapshot().activities.flatMap((entry) => entry.agentUpdate ?? [])
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      memberId: qaId,
      name: 'Release QA',
      changedFields: ['Name', 'Instructions', 'Model'],
    })

    await f.controller.shutdown()
    const restarted = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restarted)
    await restarted.initialize()
    expect(restarted.team(f.projectId).members.some((member) => member.id === qaId)).toBe(false)
    expect(restarted.team(f.projectId).members.some((member) => member.id === frontendId)).toBe(
      true,
    )
  })

  it('bypasses removal approval in Allow all mode, auto-approves on switch to Allow all, and blocks busy or stale removals', async () => {
    const f = await fixture()
    const other = (
      await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
        title: 'Busy member chat',
      })
    ).discussions.at(-1)!

    // Part 1: Pre-enabled Allow all skips removal approval and keeps Allow all active.
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const result = await invoke(tools, 'remove_agent', {
        reason: 'Clear both teammates under Allow all.',
        memberIds: ['implementer', 'reviewer'],
      })
      expect(result).toMatchObject({
        removed: [
          { id: 'implementer', name: 'Fixture implementer' },
          { id: 'reviewer', name: 'Fixture reviewer' },
        ],
        remainingCount: 1,
      })
      callbacks.event({ type: 'message', id: 'batch-removed', content: 'Removed both teammates.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Remove implementer and reviewer.',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.controller.team(f.projectId).members.map((member) => member.id)).toEqual([
      'coordinator',
    ])
    expect(
      f.controller
        .snapshot()
        .activities.some(
          (entry) =>
            entry.label === 'Allowed: Remove 2 Agents from this Team' &&
            entry.detail.includes('Allowed by Allow all for this discussion.'),
        ),
    ).toBe(true)
    const grantsAfterRemoval = await new ToolGrantStore(new StoragePaths(f.directory)).read(
      toolSessionId(f.projectId, f.discussionId),
    )
    expect(grantsAfterRemoval.mode).toBe('allow_all')

    // Recreate two teammates and return to Manual mode for Parts 2 & 3.
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'manual',
    })
    const busyMember = userAgent({ name: 'Busy Specialist' })
    const idleMember = userAgent({ name: 'Idle Specialist' })
    await f.controller.command({ type: 'create-agent', projectId: f.projectId, agent: busyMember })
    await f.controller.command({ type: 'create-agent', projectId: f.projectId, agent: idleMember })

    // Part 2: Switching from Manual to Allow all while removal approval is pending auto-approves it.
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'remove_agent', {
          reason: 'Remove idle specialist.',
          memberId: idleMember.id,
        }),
      ).resolves.toMatchObject({
        removed: [{ id: idleMember.id, name: 'Idle Specialist' }],
        remainingCount: 2,
      })
      callbacks.event({ type: 'message', id: 'auto-removed', content: 'Removed after Allow all.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Remove Idle Specialist.',
    })
    const pendingRemoval = await approval(f.controller)
    expect(pendingRemoval).toMatchObject({
      title: 'Remove Idle Specialist',
      approveLabel: 'Confirm removal',
    })
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    await idle(f.controller)
    expect(f.controller.team(f.projectId).members.some((m) => m.id === idleMember.id)).toBe(false)

    // Part 3: Busy teammate cannot be removed even under Allow all.
    const entered = deferred()
    const release = deferred()
    const coordinatorDone = deferred()
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === busyMember.id) {
        entered.resolve()
        await release.promise
        callbacks.event({ type: 'message', id: 'busy-done', content: 'Finished work.' })
        return
      }
      try {
        await expect(
          invoke(tools, 'remove_agent', {
            reason: 'Try removing a running teammate.',
            memberId: busyMember.id,
          }),
        ).rejects.toThrow(/busy/)
      } finally {
        coordinatorDone.resolve()
      }
      callbacks.event({ type: 'message', id: 'blocked-busy', content: 'Kept busy teammate.' })
    }
    try {
      await f.controller.command({
        type: 'send',
        discussionId: other.id,
        memberId: busyMember.id,
        content: 'Keep working.',
      })
      await entered.promise
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Try removing Busy Specialist.',
      })
      await coordinatorDone.promise
      expect(f.controller.team(f.projectId).members.some((m) => m.id === busyMember.id)).toBe(true)
    } finally {
      release.resolve()
    }
    await idle(f.controller)
    expect(f.controller.snapshot().discussions.every((entry) => entry.error === null)).toBe(true)
  })
})
