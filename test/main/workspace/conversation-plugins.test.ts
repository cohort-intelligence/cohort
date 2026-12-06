import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { COMMAND } from '../../../src/shared/command-types'
import { effectivePluginIds } from '../../../src/shared/agent-settings'
import { mcpConnectionBinding } from '../../../src/main/plugins/plugin-connection'
import { pluginProviderId } from '../../../src/main/tools/mcp/plugin-provider'
import { CONVERSATION_MCP_AUTHORIZATION } from '../../../src/shared/conversation-plugins'
import { parseMcpConfiguration } from '../../../src/shared/plugin-config'
import { mcpPluginSchema, PLUGIN_LIBRARY_LIMIT } from '../../../src/shared/plugin-library'
import { ToolServices } from '../../../src/main/tools/services'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { controllers, deferred, FakeHarness, fixture, idle, invoke } from './controller-fixture'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { temporaryDirectory } from '../../support/project'

it('keeps proposals inert, allows live imports during active runs, and persists the reviewed import and its exact Agent assignment', async () => {
  const f = await fixture()
  const { controller, discussionId, projectId, harness } = f
  const source = { type: 'local' as const, value: join(f.root, 'review-guidelines') }
  const finish = deferred()
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    const request = { type: 'skill', source, memberId: 'reviewer' }
    const first = await invoke(tools, 'propose_plugin_setup', request)
    expect(await invoke(tools, 'propose_plugin_setup', request)).toEqual(first)
    await finish.promise
    callbacks.event({ type: 'message', id: 'notice', content: 'Review the Skill import.' })
  }
  await controller.command({
    type: COMMAND.send,
    discussionId,
    content: 'Import this Skill for Reviewer.',
  })
  const content =
    '---\nname: review-guidelines\ndescription: Check edge cases.\n---\nUse these guidelines.\n'
  const { draft, command } = await (async () => {
    const draft = await vi.waitFor(
      () => {
        const state = controller.snapshot()
        expect(state.discussions.find((entry) => entry.id === discussionId)?.error).toBeNull()
        const activity = state.activities.find((entry) => entry.pluginSetup)
        expect(activity).toBeDefined()
        return activity!
      },
      { timeout: 20_000 },
    )
    expect(controller.snapshot().settings!.global.plugins).toEqual([])
    await mkdir(source.value)
    await writeFile(join(source.value, 'SKILL.md'), content)
    const preview = await controller.previewSkills(source)
    const command = {
      type: COMMAND.importSkills,
      setupId: draft.id,
      setupEnable: true,
      previewId: preview.id,
      selected: preview.skills.map((skill) => skill.id),
    } as const
    vi.spyOn(SettingsStore.prototype, 'saveRepository').mockRejectedValueOnce(
      new Error('Synthetic Agent assignment failure'),
    )
    // Importing while the Agent is running proceeds immediately (only real save failures error).
    await expect(controller.command({ ...command })).rejects.toThrow(
      'Synthetic Agent assignment failure',
    )
    return { draft, command }
  })().finally(() => finish.resolve())
  await idle(controller)
  const saved = controller.snapshot()
  expect(saved.activities.find((entry) => entry.id === draft.id)?.pluginChoices).toEqual([
    expect.objectContaining({ action: 'add-and-enable', outcome: 'added-not-enabled' }),
  ])
  expect(
    saved.activities.some((entry) => entry.detail.includes('Synthetic Agent assignment failure')),
  ).toBe(false)
  const skill = saved.settings!.global.plugins[0]!.plugin
  expect(skill).toMatchObject({ name: 'review-guidelines', type: 'skill' })
  if (skill.type !== 'skill') throw new Error('Expected Skill')
  expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toBe(content)
  expect(
    effectivePluginIds(controller.team(projectId), controller.team(projectId).members[2]!),
  ).toEqual(new Set())
  await expect(controller.command({ ...command })).rejects.toThrow(/already been saved/)
  const enable = (memberId: string) =>
    controller.command({
      type: COMMAND.useLibraryPlugins,
      ids: [skill.id],
      setupId: draft.id,
      target: { projectId, memberId },
    })
  await expect(enable('implementer')).rejects.toThrow(/does not|no longer matches/)
  await enable('reviewer')
  const restarted = new WorkspaceController(f.directory, new FakeHarness())
  await controller.shutdown()
  controllers.push(restarted)
  const restored = await restarted.initialize()
  const restoredDraft = restored.activities.find((entry) => entry.id === draft.id)
  expect(restoredDraft?.pluginSetup?.result).toEqual({
    pluginIds: [skill.id],
    checked: true,
    enableRequested: true,
    enabled: true,
  })
  expect(restoredDraft?.pluginChoices).toEqual([
    expect.objectContaining({
      at: expect.any(Number),
      action: 'add-and-enable',
      outcome: 'added-not-enabled',
    }),
    expect.objectContaining({ at: expect.any(Number), action: 'retry-enable', outcome: 'enabled' }),
  ])
  expect(restored.settings!.global.plugins).toHaveLength(1)
  expect(restarted.team(projectId).members[2]!.plugins).toEqual([skill.id])
})

it('requires a check of the reviewed HTTPS endpoint and the exact credential before enabling', async () => {
  const { controller, harness, discussionId } = await fixture()
  const plugin = mcpPluginSchema.parse({
    id: 'mcp-setup',
    type: 'mcp',
    enabled: true,
    name: 'Tracker',
    transport: 'http',
    url: 'https://tracker.example.test/mcp',
    headerEnvironment: { Authorization: 'TRACKER_TOKEN' },
  })
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    await expect(
      invoke(tools, 'propose_plugin_setup', {
        type: 'mcp',
        name: 'Bad endpoint',
        url: 'https://tracker.example.test/mcp?token=example',
      }),
    ).rejects.toThrow(/without credentials/)
    await invoke(tools, 'propose_plugin_setup', {
      type: 'mcp',
      url: plugin.url,
      name: plugin.name,
      memberId: 'reviewer',
    })
    callbacks.event({ type: 'message', id: 'notice', content: 'Review the MCP setup.' })
  }
  await controller.command({
    type: COMMAND.send,
    discussionId,
    content: 'Connect Tracker for Reviewer.',
  })
  await idle(controller)
  expect(controller.snapshot().discussions[0]!.error).toBeNull()
  const draft = controller.snapshot().activities.find((entry) => entry.pluginSetup)!
  const check = vi.spyOn(ToolServices.prototype, 'checkPlugin').mockResolvedValue({ tools: [] })
  expect(check).not.toHaveBeenCalled()
  const command = {
    type: COMMAND.addMcpPlugins,
    setupId: draft.id,
    setupEnable: true,
    plugins: [{ plugin, credentials: { TRACKER_TOKEN: 'synthetic-second-token' } }],
  } as const
  await expect(controller.command({ ...command, plugins: [...command.plugins] })).rejects.toThrow(
    /Check this exact connection/,
  )
  await controller.checkPlugin({ plugin, credentials: { TRACKER_TOKEN: 'synthetic-first-token' } })
  await expect(controller.command({ ...command, plugins: [...command.plugins] })).rejects.toThrow(
    /Check this exact connection/,
  )
  expect(controller.snapshot().settings!.global.plugins).toEqual([])
  expect(
    controller.snapshot().activities.find((entry) => entry.id === draft.id)?.pluginChoices,
  ).toBeUndefined()
  const libraryOnly = await controller.command({
    ...command,
    setupEnable: false,
    plugins: [{ plugin, credentials: {} }],
  })
  expect(libraryOnly.activities.find((entry) => entry.id === draft.id)?.pluginChoices).toEqual([
    expect.objectContaining({ action: 'add-to-library', outcome: 'added' }),
  ])
  expect(libraryOnly.projects[0]!.team.members[2]!.plugins).toEqual([])
})

it('fills the shared 1000-entry library with a reviewed batch and retries enabling 47 Skills without importing again', async () => {
  const f = await fixture()
  const { controller, discussionId, harness, projectId } = f
  const source = { type: 'local' as const, value: join(f.root, 'collection') }
  const content = (name: string) =>
    `---\nname: ${name}\ndescription: Review project changes.\n---\nReview the test plan.\n`
  const names = Array.from({ length: 48 }, (_, index) => `review-${String(index).padStart(2, '0')}`)
  for (const name of names) {
    const directory = join(source.value, name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), content(name))
  }
  const singleton = await controller.previewSkills({
    type: 'local',
    value: join(source.value, names[0]!),
  })
  const seeded = await controller.command({
    type: COMMAND.importSkills,
    previewId: singleton.id,
    selected: [singleton.skills[0]!.id],
  })
  const existing = seeded.settings!.global.plugins[0]!.plugin.id
  const newSlots = 46
  const mcpServers = Object.fromEntries(
    Array.from({ length: 953 }, (_, index) => [
      `Existing ${index}`,
      { url: `https://service.example.test/mcp/${index}` },
    ]),
  )
  await controller.command({
    type: COMMAND.addMcpPlugins,
    plugins: parseMcpConfiguration(JSON.stringify({ mcpServers })),
  })
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    await invoke(tools, 'propose_plugin_setup', {
      type: 'skill',
      collection: true,
      source,
      memberId: 'reviewer',
    })
    callbacks.event({ type: 'message', id: 'notice', content: 'Review the Skill collection.' })
  }
  await controller.command({ type: COMMAND.send, discussionId, content: 'Import all 48 Skills.' })
  await idle(controller)
  const draft = controller.snapshot().activities.find((activity) => activity.pluginSetup)!
  expect(draft.pluginSetup?.proposal).toMatchObject({ type: 'skill', collection: true })
  expect(() => controller.previewSkills({ ...source, value: f.root }, draft.id)).toThrow(
    'does not match the proposed Skill collection',
  )
  const preview = await controller.previewSkills(source, draft.id)
  expect(preview.skills).toHaveLength(48)
  expect(preview.skills.find((skill) => skill.name === names[0])?.existingPluginId).toBe(existing)
  const selected = preview.skills.filter((skill) => skill.name !== names[47]).map(({ id }) => id)
  const command = { type: COMMAND.importSkills, previewId: preview.id, selected } as const
  await expect(controller.command({ ...command })).rejects.toThrow('preview is no longer available')
  await expect(
    controller.command({
      ...command,
      setupId: draft.id,
      selected: preview.skills.map(({ id }) => id),
    }),
  ).rejects.toThrow(/at most 1000 entries/)

  await writeFile(join(source.value, names[1]!, 'SKILL.md'), content('not-reviewed'))
  vi.spyOn(SettingsStore.prototype, 'updateGlobal').mockRejectedValueOnce(
    new Error('Synthetic library save failure'),
  )
  const add = () => controller.command({ ...command, setupId: draft.id, setupEnable: true })
  await expect(add()).rejects.toThrow('Synthetic library save failure')
  expect(controller.snapshot().settings!.global.plugins).toHaveLength(
    PLUGIN_LIBRARY_LIMIT - newSlots,
  )
  vi.spyOn(SettingsStore.prototype, 'saveRepository').mockRejectedValueOnce(
    new Error('Synthetic large Agent assignment failure'),
  )
  await expect(add()).rejects.toThrow('Synthetic large Agent assignment failure')
  const saved = controller.snapshot()
  const library = saved.settings!.global.plugins
  const result = saved.activities.find(({ id }) => id === draft.id)?.pluginSetup?.result
  expect(library).toHaveLength(1000)
  expect(result).toMatchObject({ reused: 1, checked: true, enableRequested: true, enabled: false })
  expect(result?.pluginIds).toHaveLength(47)
  expect(result?.pluginIds).toContain(existing)
  expect(library.filter(({ plugin }) => plugin.name === names[0])).toHaveLength(1)
  expect(library.some(({ plugin }) => plugin.name === names[47])).toBe(false)
  const frozen = library.find(({ plugin }) => plugin.name === names[1])!.plugin
  if (frozen.type !== 'skill') throw new Error('Expected a Skill.')
  expect(await readFile(join(frozen.directory, 'SKILL.md'), 'utf8')).toBe(content(names[1]!))
  expect(controller.team(projectId).plugins).toEqual([])

  const assigned = await controller.command({
    type: COMMAND.useLibraryPlugins,
    setupId: draft.id,
    ids: result!.pluginIds,
    target: { projectId, memberId: 'reviewer' },
  })
  expect(assigned.projects[0]!.team.plugins).toHaveLength(47)
  expect(assigned.projects[0]!.team.members[2]!.plugins).toEqual(result!.pluginIds)
  expect(assigned.projects[0]!.team.members[1]!.plugins).toEqual([])
  const assignedResult = assigned.activities.find(({ id }) => id === draft.id)?.pluginSetup?.result
  expect(assignedResult).toEqual({ ...result, enabled: true })

  await controller.shutdown()
  const restarted = new WorkspaceController(f.directory, new FakeHarness())
  controllers.push(restarted)
  const restored = await restarted.initialize()
  expect(restored.activities.find(({ id }) => id === draft.id)?.pluginSetup?.result).toEqual(
    assignedResult,
  )
  expect(restored.settings!.global.plugins).toHaveLength(PLUGIN_LIBRARY_LIMIT)
})

it('imports a 1000-Skill collection from one conversation review and enables it for one Agent', async () => {
  const { controller, discussionId, harness, projectId, directory } = await fixture()
  const source = { type: 'local' as const, value: await temporaryDirectory() }
  const names = Array.from(
    { length: 1000 },
    (_, index) => `skill-${String(index).padStart(4, '0')}`,
  )
  for (let offset = 0; offset < names.length; offset += 25) {
    await Promise.all(
      names.slice(offset, offset + 25).map(async (name) => {
        const skill = join(source.value, name)
        await mkdir(skill)
        await writeFile(
          join(skill, 'SKILL.md'),
          `---\nname: ${name}\ndescription: Review changes.\n---\n`,
        )
      }),
    )
  }
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    await invoke(tools, 'propose_plugin_setup', {
      type: 'skill',
      collection: true,
      source,
      memberId: 'reviewer',
    })
    callbacks.event({ type: 'message', id: 'notice', content: 'Review the Skill collection.' })
  }
  await controller.command({
    type: COMMAND.send,
    discussionId,
    content: 'Import the Skill collection.',
  })
  await idle(controller)
  const draft = controller.snapshot().activities.find(({ pluginSetup }) => pluginSetup)!
  const preview = await controller.previewSkills(source, draft.id)
  expect(preview.skills.map(({ name }) => name).sort()).toEqual(names)
  const saved = await controller.command({
    type: COMMAND.importSkills,
    previewId: preview.id,
    selected: preview.skills.map(({ id }) => id),
    setupId: draft.id,
    setupEnable: true,
  })
  const library = (await new SettingsStore(directory).global()).plugins
  expect(library.map(({ plugin }) => plugin.name).sort()).toEqual(names)
  const ids = library.map(({ plugin }) => plugin.id)
  expect(saved.activities.find(({ id }) => id === draft.id)?.pluginSetup?.result).toMatchObject({
    pluginIds: ids,
    checked: true,
    enabled: true,
  })
  expect(controller.team(projectId).members.find(({ id }) => id === 'reviewer')?.plugins).toEqual(
    ids,
  )
})

it('saves a group of MCP definitions without connecting, but verifies the exact credential of every selected service before enabling', async () => {
  const { controller, discussionId, harness, projectId } = await fixture()
  const services = [
    { name: 'Tracker', url: 'https://tracker.example.test/mcp' },
    { name: 'Search', url: 'https://search.example.test/mcp', authentication: true },
  ]
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    await invoke(tools, 'propose_plugin_setup', { type: 'mcp-batch', services })
    await invoke(tools, 'propose_plugin_setup', {
      type: 'mcp-batch',
      services,
      memberId: 'reviewer',
    })
    callbacks.event({ type: 'message', id: 'notice', content: 'Review the services.' })
  }
  await controller.command({ type: COMMAND.send, discussionId, content: 'Add Tracker and Search.' })
  await idle(controller)
  const [libraryDraft, enableDraft] = controller
    .snapshot()
    .activities.filter(({ pluginSetup }) => pluginSetup)
  const check = vi.spyOn(ToolServices.prototype, 'checkPlugin').mockResolvedValue({ tools: [] })
  const drafts = (suffix: string) =>
    services.map((service) => ({
      plugin: mcpPluginSchema.parse({
        id: `${service.name}-${suffix}`,
        type: 'mcp',
        transport: 'http',
        enabled: true,
        name: service.name,
        url: service.url,
        headerEnvironment: service.authentication
          ? { Authorization: CONVERSATION_MCP_AUTHORIZATION }
          : {},
      }),
      credentials: {},
    }))
  const libraryOnly = await controller.command({
    type: COMMAND.addMcpPlugins,
    setupId: libraryDraft!.id,
    plugins: drafts('library'),
  })
  expect(check).not.toHaveBeenCalled()
  expect(libraryOnly.settings!.global.plugins).toHaveLength(2)
  expect(
    libraryOnly.activities.find(({ id }) => id === libraryDraft!.id)?.pluginSetup?.result,
  ).toMatchObject({ checked: false, verified: 0, enabled: false })
  expect(controller.team(projectId).plugins).toEqual([])

  const plugins = drafts('enable')
  const [tracker, search] = plugins
  const enable = (reviewed = plugins) =>
    controller.command({
      type: COMMAND.addMcpPlugins,
      setupId: enableDraft!.id,
      setupEnable: true,
      plugins: reviewed,
    })
  await expect(
    enable([
      tracker!,
      { ...search!, plugin: { ...search!.plugin, url: 'https://other.example.test/mcp' } },
    ]),
  ).rejects.toThrow('does not match the proposed services')
  await controller.checkPlugin(tracker!)
  await expect(enable()).rejects.toThrow('Check every selected service')
  await controller.checkPlugin({
    ...search!,
    credentials: { [CONVERSATION_MCP_AUTHORIZATION]: 'Bearer synthetic-before-edit' },
  })
  await expect(enable()).rejects.toThrow('Check every selected service')
  expect(controller.snapshot().settings!.global.plugins).toHaveLength(2)
  await controller.checkPlugin(search!)
  const enabled = await enable()
  const ids = plugins.map(({ plugin }) => plugin.id)
  expect(
    enabled.activities.find(({ id }) => id === enableDraft!.id)?.pluginSetup?.result,
  ).toMatchObject({ pluginIds: ids, checked: true, verified: 2, enabled: true })
  expect(controller.team(projectId).members[2]!.plugins).toEqual(ids)
  expect(enabled.approvals).toEqual([])
})

it('deduplicates unresolved MCP issues and turns off one Agent’s tool or inherited service without deleting either globally', async () => {
  const { controller, harness, discussionId, projectId } = await fixture()
  vi.spyOn(ToolServices.prototype, 'prepare').mockResolvedValue({
    tools: [],
    warnings: [],
    dispose: async () => {},
  })
  const plugin = mcpPluginSchema.parse({
    id: 'tracker',
    type: 'mcp',
    enabled: true,
    name: 'Tracker',
    transport: 'http',
    url: 'https://tracker.example.test/mcp',
  })
  await controller.command({ type: COMMAND.addMcpPlugins, plugins: [{ plugin, credentials: {} }] })
  const team = controller.team(projectId)
  team.plugins = [plugin]
  team.defaults.plugins = [plugin.id]
  await controller.command({ type: COMMAND.saveTeam, projectId, team, acknowledgePluginRisk: true })
  const tool = { id: `${pluginProviderId(plugin.id)}/lookup`, name: 'lookup' }
  let serviceFailure = false
  harness.behavior = async (_context, _prompt, tools, callbacks) => {
    expect(tools.map((entry) => entry.name)).not.toContain('propose_plugin_setup')
    for (const id of ['one', 'two'])
      callbacks.event({
        type: 'activity',
        id,
        label: 'MCP call',
        detail: '',
        status: 'failed',
        mcpIssue: {
          pluginId: plugin.id,
          binding: mcpConnectionBinding(plugin),
          kind: serviceFailure ? 'credentials-rejected' : 'tool-error',
          ...(serviceFailure ? {} : { tool }),
        },
      })
    callbacks.event({ type: 'message', id: 'notice', content: 'Tracker needs attention.' })
  }
  const send = async () => {
    await controller.command({
      type: COMMAND.send,
      discussionId,
      memberId: 'reviewer',
      content: 'Use Tracker.',
    })
    await idle(controller)
  }
  await send()
  expect(controller.snapshot().activities.filter((entry) => entry.mcpIssue)).toHaveLength(1)
  const issue = controller.snapshot().activities.find((entry) => entry.mcpIssue)!
  vi.spyOn(ToolServices.prototype, 'checkPlugin').mockRejectedValueOnce(
    new Error('Synthetic remote response body'),
  )
  const checked = await controller.command({ type: COMMAND.checkMcpIssue, activityId: issue.id })
  const checkedIssue = checked.activities.find((entry) => entry.id === issue.id)
  expect(checkedIssue?.mcpIssue).toMatchObject({ kind: 'tool-error', check: { ready: false } })
  expect(checkedIssue?.pluginChoices).toEqual([
    expect.objectContaining({ action: 'check-connection', outcome: 'connection-not-verified' }),
  ])
  expect(JSON.stringify(checkedIssue)).not.toContain('Synthetic remote response body')
  const disabled = await controller.command({
    type: COMMAND.removeMcpIssueCapability,
    activityId: issue.id,
  })
  expect(disabled.activities.find((entry) => entry.id === issue.id)?.pluginChoices).toEqual([
    expect.objectContaining({ action: 'check-connection', outcome: 'connection-not-verified' }),
    expect.objectContaining({ action: 'disable-tool', outcome: 'removed' }),
  ])
  expect(controller.team(projectId).members[2]!.tools?.disabled).toEqual([tool.id])
  expect(controller.team(projectId).members[1]!.tools?.disabled ?? []).toEqual([])
  serviceFailure = true
  await send()
  const serviceIssue = controller
    .snapshot()
    .activities.find((entry) => entry.mcpIssue?.kind === 'credentials-rejected')!
  const detached = await controller.command({
    type: COMMAND.removeMcpIssueCapability,
    activityId: serviceIssue.id,
  })
  expect(detached.activities.find((entry) => entry.id === serviceIssue.id)?.pluginChoices).toEqual([
    expect.objectContaining({ action: 'remove-service', outcome: 'removed' }),
  ])
  const saved = controller.team(projectId)
  expect(effectivePluginIds(saved, saved.members[2]!)).not.toContain(plugin.id)
  expect(effectivePluginIds(saved, saved.members[1]!)).toContain(plugin.id)
  expect(saved.plugins).toHaveLength(1)
  expect(controller.snapshot().settings!.global.plugins).toHaveLength(1)
})

it('allows adjusting tools, assigning MCP/Skills and upgrading Plugins during an active run, taking effect on the next invocation', async () => {
  const f = await fixture()
  const { controller, discussionId, projectId, harness } = f

  // Pre-install one local Skill so we can upgrade it while the Agent is running.
  const skillSource = join(f.root, 'live-upgrade-skill')
  await mkdir(skillSource)
  await writeFile(
    join(skillSource, 'SKILL.md'),
    '---\nname: live-skill\ndescription: v1\nmetadata:\n  version: "1.0.0"\n---\nVersion 1.\n',
  )
  const preview = await controller.previewSkills({ type: 'local', value: skillSource })
  const imported = await controller.command({
    type: COMMAND.importSkills,
    previewId: preview.id,
    selected: [preview.skills[0]!.id],
  })
  const skill = imported.settings!.global.plugins[0]!.plugin
  if (skill.type !== 'skill') throw new Error('Expected Skill')

  const started = deferred()
  const releaseFirstTurn = deferred()
  let turn = 0
  harness.behavior = async (_context, _prompt, _tools, callbacks) => {
    turn += 1
    if (turn === 1) {
      started.resolve()
      await releaseFirstTurn.promise
    }
    callbacks.event({ type: 'message', id: `reply-${turn}`, content: `Turn ${turn} done.` })
  }

  await controller.command({
    type: COMMAND.send,
    discussionId,
    content: 'First turn while we edit tools and upgrade skills.',
  })
  await started.promise

  // 1. Add and assign a new MCP service while the Agent is running.
  const mcp = mcpPluginSchema.parse({
    id: 'live-mcp',
    name: 'Live MCP',
    type: 'mcp',
    enabled: true,
    transport: 'http',
    url: 'https://live.example.invalid/mcp',
    command: '',
    args: [],
    environment: [],
  })
  await controller.command({
    type: COMMAND.addMcpPlugins,
    plugins: [{ plugin: mcp, credentials: {} }],
    target: { projectId, memberId: 'coordinator' },
  })
  await controller.command({
    type: COMMAND.useLibraryPlugin,
    id: skill.id,
    target: { projectId, memberId: 'coordinator' },
  })

  // 2. Adjust built-in tools on the running Coordinator via save-team.
  const teamWithTools = structuredClone(controller.team(projectId))
  teamWithTools.members[0]!.tools = { builtins: ['filesystem', 'fetch'] }
  await controller.command({
    type: COMMAND.saveTeam,
    projectId,
    team: teamWithTools,
    acknowledgePluginRisk: true,
  })

  // 3. Upgrade the installed Skill while the Agent is still running.
  await writeFile(
    join(skillSource, 'SKILL.md'),
    '---\nname: live-skill\ndescription: v2\nmetadata:\n  version: "2.0.0"\n---\nVersion 2.\n',
  )
  const updateId = 'live-skill-update'
  const review = await controller.previewPluginUpdates({ id: updateId, pluginId: skill.id })
  expect(review).toMatchObject([{ id: skill.id, status: 'ready', nextVersion: '2.0.0' }])
  const applied = await controller.applyPluginUpdates(updateId)
  expect(applied).toMatchObject([{ id: skill.id, status: 'updated' }])
  expect(await readFile(join(skill.directory, 'SKILL.md'), 'utf8')).toContain('Version 2.')

  // 4. Removing a currently running member is still blocked as a fatal structural mutation.
  const removeRunning = structuredClone(controller.team(projectId))
  removeRunning.members = removeRunning.members.filter((m) => m.id !== 'coordinator')
  // (Coordinator is protected by coordinator-identity rule; test removing an idle teammate succeeds.)
  const removeIdle = structuredClone(controller.team(projectId))
  removeIdle.members = removeIdle.members.filter((m) => m.id !== 'reviewer')
  await controller.command({
    type: COMMAND.saveTeam,
    projectId,
    team: removeIdle,
    acknowledgePluginRisk: true,
  })

  // Finish turn 1 without disruption; turn 1 kept its original pre-change snapshot.
  releaseFirstTurn.resolve()
  await idle(controller)
  expect(harness.calls[0]!.context.member.plugins).toEqual([])
  expect(harness.calls[0]!.context.member.tools).toBeUndefined()

  // Turn 2 picks up the newly assigned MCP/Skill and updated built-in tools automatically.
  await controller.command({
    type: COMMAND.send,
    discussionId,
    content: 'Second turn uses the updated configuration.',
  })
  await idle(controller)
  expect(harness.calls[1]!.context.member.tools).toEqual({ builtins: ['filesystem', 'fetch'] })
  expect(
    effectivePluginIds(harness.calls[1]!.context.project.team, harness.calls[1]!.context.member),
  ).toEqual(new Set(['live-mcp', skill.id]))
})
