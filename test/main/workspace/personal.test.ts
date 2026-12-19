import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as projectFiles from '../../../src/main/projects/project-files'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { assignPlugin, effectivePluginIds } from '../../../src/shared/agent-settings'
import { PERSONAL_SPACE_ID } from '../../../src/shared/personal'
import { testCredentialCipher } from '../../support/credential-cipher'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { controllers, deferred, FakeHarness, idle, personalFixture } from './controller-fixture'

describe('Instant conversations without a workspace', () => {
  it('starts, chats and restores without inspecting Git or exposing project and Team tools', async () => {
    const inspect = vi.spyOn(projectFiles, 'inspectProject')
    const f = await personalFixture()
    expect(f.snapshot.activeProjectId).toBeNull()
    expect(f.snapshot.projects).toEqual([])
    expect(f.snapshot.personal).toMatchObject({
      id: PERSONAL_SPACE_ID,
      name: 'Instant',
      files: [],
      changes: [],
      scripts: {},
    })
    expect(f.snapshot.personal!.team.members).toHaveLength(1)
    expect(f.snapshot.discussions).toEqual([])
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussion = created.discussions[0]!
    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Explain a useful idea.\nKeep it short.',
    })
    await idle(f.controller)
    const call = f.harness.calls[0]!
    expect(call.tools).toEqual([])
    expect(call.context.project.id).toBe(PERSONAL_SPACE_ID)
    expect(call.context.workspace).toBeUndefined()
    expect(call.context.knowledge).toEqual([])
    expect(call.context.directory).toBe(join(f.directory, 'scratch', 'personal', discussion.id))
    expect((await stat(call.context.directory)).isDirectory()).toBe(true)
    expect(call.prompt).not.toContain('Coordinator startup context')
    expect(call.prompt).not.toContain('Current Team Definition')
    expect(inspect).not.toHaveBeenCalled()
    const restored = await new WorkspaceStore(f.directory).load()
    expect(restored.projects).toEqual([])
    expect(restored.activeProjectId).toBeNull()
    expect(restored.discussions[0]).toMatchObject({
      projectId: PERSONAL_SPACE_ID,
      title: 'Explain a useful idea. Keep it short.',
      status: 'idle',
      error: null,
    })
    expect(restored.discussions[0]!.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ])
    const paths = new StoragePaths(f.directory)
    const index = JSON.parse(await readFile(join(f.directory, 'workspace.json'), 'utf8'))
    expect(index).toMatchObject({ version: 2, repositoryIds: [], personal: true })
    const history = JSON.parse(
      await readFile(paths.history(PERSONAL_SPACE_ID, discussion.id), 'utf8'),
    )
    expect(history.version).toBe(2)
    expect(paths.repository(PERSONAL_SPACE_ID)).toBe(join(f.directory, 'personal'))
    expect(paths.attachments(toolSessionId(PERSONAL_SPACE_ID, discussion.id))).toContain(
      join('personal', 'sessions', discussion.id),
    )
    expect(paths.toolGrants(toolSessionId(PERSONAL_SPACE_ID, discussion.id))).not.toContain(
      join('repositories', PERSONAL_SPACE_ID),
    )
  })

  it('reuses an empty personal draft instead of creating hidden empty histories', async () => {
    const f = await personalFixture()
    const command = { type: 'create-discussion', projectId: PERSONAL_SPACE_ID } as const
    const first = await f.controller.command(command)
    const second = await f.controller.command(command)
    expect(second.discussions).toHaveLength(1)
    expect(second.discussions[0]!.id).toBe(first.discussions[0]!.id)
    await f.controller.command({
      type: 'send',
      discussionId: first.discussions[0]!.id,
      content: 'First chat',
    })
    await idle(f.controller)
    const next = await f.controller.command(command)
    expect(next.discussions).toHaveLength(2)
    expect(next.discussions[1]).toMatchObject({ title: 'New chat', messages: [] })
  })

  it('starts fresh Instant entries with no old Context and only one unrecorded draft', async () => {
    const f = await personalFixture()
    const first = await f.controller.command({ type: 'start-instant' })
    const draft = first.discussions[0]!
    const path = join(f.directory, 'scratch-context.txt')
    await writeFile(path, 'Context for an unsent scratch chat.')
    const imported = await f.controller.importSelectedFiles(draft.id, [path], 'context')
    await f.controller.command({
      type: 'set-context',
      discussionId: draft.id,
      paths: [],
      attachmentIds: imported.attachments.map((item) => item.id),
    })
    let previous = draft.id
    for (let index = 0; index < 3; index++) {
      const next = await f.controller.command({ type: 'start-instant' })
      expect(next.activeProjectId).toBeNull()
      expect(next.discussions).toHaveLength(1)
      const current = next.discussions[0]!
      expect(current.id).not.toBe(previous)
      expect(current).toMatchObject({ title: 'New chat', messages: [], contextFiles: [] })
      expect(current.contextAttachments ?? []).toEqual([])
      previous = current.id
    }
    const restored = await new WorkspaceStore(f.directory).load()
    expect(restored.discussions.map((item) => item.id)).toEqual([previous])
    expect(restored.version).toBe(2)
    expect(f.harness.calls).toEqual([])
  })

  it('keeps recorded Instant history and targeted history navigation separate from fresh entry', async () => {
    const f = await personalFixture()
    const initial = await f.controller.command({ type: 'start-instant' })
    const recordedId = initial.discussions[0]!.id
    await f.controller.command({
      type: 'send',
      discussionId: recordedId,
      content: 'Keep this conversation in history.',
    })
    await idle(f.controller)
    const recorded = f.controller.snapshot().discussions.find((item) => item.id === recordedId)!
    const opened = await f.controller.openProject(await makeRepository())
    const recent = opened.recentWorkspaces
    const selected = await f.controller.command({ type: 'select-personal' })
    expect(selected.discussions).toEqual(opened.discussions)
    const fresh = await f.controller.command({ type: 'start-instant' })
    expect(fresh.activeProjectId).toBeNull()
    expect(fresh.discussions.find((item) => item.id === recordedId)).toEqual(recorded)
    expect(fresh.discussions.filter((item) => item.projectId === PERSONAL_SPACE_ID)).toHaveLength(2)
    expect(fresh.projects).toEqual(opened.projects)
    expect(fresh.recentWorkspaces).toEqual(recent)
    const restored = await new WorkspaceStore(f.directory).load()
    expect(restored.discussions.find((item) => item.id === recordedId)).toEqual(recorded)
    expect(
      restored.discussions.filter((item) => item.projectId === PERSONAL_SPACE_ID),
    ).toHaveLength(2)
  })

  it('rejects project abilities and multi-agent configuration in Main, not only in the UI', async () => {
    const f = await personalFixture()
    const state = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = state.discussions[0]!.id
    const scope = (await f.controller.workbenchContext(PERSONAL_SPACE_ID)).scope
    for (const work of [
      () => f.controller.readWorkbenchFile(scope, 'file.txt'),
      () => f.controller.gitStatus(scope),
    ])
      await expect(
        (async () => {
          await work()
        })(),
      ).rejects.toThrow('Open a folder or worktree')
    await expect(
      f.controller.command({ type: 'select-project', projectId: PERSONAL_SPACE_ID }),
    ).rejects.toThrow('Open a folder or worktree')
    await expect(
      f.controller.command({ type: 'refresh', projectId: PERSONAL_SPACE_ID }),
    ).rejects.toThrow('Open a folder or worktree')
    await expect(
      f.controller.command({ type: 'set-context', discussionId, paths: ['file.txt'] }),
    ).rejects.toThrow('Instant chats accept selected text files')
    await expect(
      f.controller.command({ type: 'run-check', discussionId, name: 'test' }),
    ).rejects.toThrow('Open a folder or worktree')
    const team = structuredClone(state.personal!.team)
    team.members.push({ ...team.members[0]!, id: 'second', name: 'Second', role: 'specialist' })
    await expect(
      f.controller.command({ type: 'save-team', projectId: PERSONAL_SPACE_ID, team }),
    ).rejects.toThrow('one assistant')
    expect(f.controller.snapshot().personal!.team).toEqual(state.personal!.team)
    expect(state.personal!.team.tools?.builtins).toEqual([
      'filesystem',
      'fetch',
      'git',
      'github',
      'shell',
    ])
    expect(state.personal!.team.members[0]!.tools?.builtins).toBeUndefined()
  })

  it('normalizes legacy empty Instant team built-ins on load so all built-in tools stay usable and toggleable', async () => {
    const f = await personalFixture()
    const paths = new StoragePaths(f.directory)
    const metadataPath = paths.repositoryMetadata(PERSONAL_SPACE_ID)
    const saved = JSON.parse(await readFile(metadataPath, 'utf8'))
    saved.agent.tools = { builtins: [], permissions: {} }
    delete saved.agent.members[0].tools
    await writeFile(metadataPath, JSON.stringify(saved))
    await f.controller.shutdown()

    const restored = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restored)
    const reloaded = await restored.initialize()
    expect(reloaded.personal!.team.tools?.builtins).toEqual([
      'filesystem',
      'fetch',
      'git',
      'github',
      'shell',
    ])
    expect(reloaded.personal!.team.members[0]!.tools?.builtins).toBeUndefined()

    // Explicit user deselection on the single assistant still persists while all team built-ins stay available.
    const toggled = structuredClone(reloaded.personal!.team)
    toggled.members[0]!.tools = { builtins: ['filesystem', 'fetch', 'github', 'shell'] }
    const updated = await restored.command({
      type: 'save-team',
      projectId: PERSONAL_SPACE_ID,
      team: toggled,
    })
    expect(updated.personal!.team.tools?.builtins).toEqual([
      'filesystem',
      'fetch',
      'git',
      'github',
      'shell',
    ])
    expect(updated.personal!.team.members[0]!.tools?.builtins).toEqual([
      'filesystem',
      'fetch',
      'github',
      'shell',
    ])
  })

  it('saves the personal model privately without creating repository Team YAML', async () => {
    const f = await personalFixture()
    await f.controller.connect()
    const team = structuredClone(f.controller.snapshot().personal!.team)
    team.members[0]!.model = 'test-model'
    await f.controller.command({ type: 'save-team', projectId: PERSONAL_SPACE_ID, team })
    const paths = new StoragePaths(f.directory)
    const saved = JSON.parse(await readFile(paths.repositoryMetadata(PERSONAL_SPACE_ID), 'utf8'))
    expect(saved.agent.members[0].model).toBe('test-model')
    await expect(stat(paths.team(PERSONAL_SPACE_ID))).rejects.toMatchObject({ code: 'ENOENT' })
    const restored = await new WorkspaceStore(f.directory).load()
    expect(restored.personal!.team.members[0]!.model).toBe('test-model')
  })

  it('uses Home only for the explicit manual Terminal, with a separate stable scope', async () => {
    const f = await personalFixture()
    const context = await f.controller.workbenchContext(PERSONAL_SPACE_ID)
    expect(context.directory).toBe(await realpath(homedir()))
    expect(context.directory).not.toBe(f.snapshot.personal!.path)
    expect(context.scope).toMatchObject({
      projectId: PERSONAL_SPACE_ID,
      sourceId: PERSONAL_SPACE_ID,
    })
    expect(context.scope.directoryKey).toMatch(/^[a-f0-9]{64}$/)
    expect(await f.controller.workbenchContext(PERSONAL_SPACE_ID)).toEqual(context)
    expect(f.harness.calls).toEqual([])
    expect(f.controller.snapshot().projects).toEqual([])
  })

  it('requires file confirmation outside the active Instant discussion scratch folder', async () => {
    const f = await personalFixture()
    const first = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = first.discussions[0]!.id
    const scratch = new StoragePaths(f.directory).sessionScratch(
      toolSessionId(PERSONAL_SPACE_ID, discussionId),
    )
    await mkdir(scratch, { recursive: true })
    const path = join(scratch, 'diagram.png')
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    await writeFile(path, Buffer.from(png, 'base64'))
    const scope = { discussionId, sourceId: PERSONAL_SPACE_ID }
    const image = { kind: 'file', path } as const
    await expect(
      f.controller.readImagePreview(scope, image, true, (original) => original),
    ).resolves.toMatchObject({ width: 1, height: 1, original: `data:image/png;base64,${png}` })

    const second = await f.controller.command({ type: 'start-instant' })
    const other = second.discussions.find((item) => item.id !== discussionId)!
    const confirm = vi.fn(async () => true)
    const preview = (includeOriginal: boolean) =>
      f.controller.readImagePreview(
        { ...scope, discussionId: other.id },
        image,
        includeOriginal,
        (original) => original,
        confirm,
      )
    await expect(preview(false)).resolves.toBeNull()
    expect(confirm).not.toHaveBeenCalled()
    await expect(preview(true)).resolves.toMatchObject({ original: `data:image/png;base64,${png}` })
    expect(confirm).toHaveBeenCalledWith(await realpath(path), expect.any(AbortSignal))
  })

  it('sends actual image blobs without a workspace and isolates attachments by personal chat', async () => {
    const f = await personalFixture()
    f.harness.models[0]!.supportsVision = true
    await f.controller.connect()
    const team = structuredClone(f.controller.snapshot().personal!.team)
    team.members[0]!.model = 'test-model'
    await f.controller.command({ type: 'save-team', projectId: PERSONAL_SPACE_ID, team })
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = created.discussions[0]!.id
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const [image] = await f.controller.importImages(discussionId, [{ name: 'idea.png', data: png }])
    expect(await f.controller.readAttachment(discussionId, image!.id)).toMatchObject({
      content: `data:image/png;base64,${png}`,
    })
    await f.controller.command({
      type: 'send',
      discussionId,
      content: '',
      attachmentIds: [image!.id],
    })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.title).toBe('Image conversation')
    expect(f.harness.calls[0]!.context.attachments).toEqual([
      { type: 'blob', data: png, mimeType: 'image/png', displayName: 'idea.png' },
    ])
    const next = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const other = next.discussions.find((item) => item.id !== discussionId)!
    await expect(f.controller.readAttachment(other.id, image!.id)).rejects.toThrow()
    expect(f.harness.calls[0]!.tools).toEqual([])
  })

  it('imports immutable text Context for Instant without source access and restores it per chat', async () => {
    const f = await personalFixture()
    const sourceRead = vi.spyOn(projectFiles, 'readProjectFile')
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = created.discussions[0]!.id
    const reference = join(await temporaryDirectory(), 'instant-reference.txt')
    await writeFile(reference, 'Use this explicitly selected reference for the answer.')
    const selection = await f.controller.importSelectedFiles(discussionId, [reference], 'context')
    expect(selection.paths).toEqual([])
    expect(selection.attachments).toHaveLength(1)
    const attachmentIds = selection.attachments.map((attachment) => attachment.id)
    await f.controller.command({
      type: 'set-context',
      discussionId,
      paths: [],
      attachmentIds,
      expectedContext: { paths: [], attachmentIds: [] },
    })
    await rm(reference)
    await f.controller.command({
      type: 'send',
      discussionId,
      content: 'Explain this reference.',
    })
    await idle(f.controller)
    const call = f.harness.calls[0]!
    expect(call.prompt).toContain('External reference file: instant-reference.txt')
    expect(call.prompt).toContain('Use this explicitly selected reference for the answer.')
    expect(call.context.knowledge).toEqual([])
    expect(call.tools).toEqual([])
    expect(sourceRead).not.toHaveBeenCalled()
    const saved = await new WorkspaceStore(f.directory).load()
    expect(saved.discussions[0]!.contextFiles).toEqual([])
    expect(saved.discussions[0]!.contextAttachments).toEqual(selection.attachments)
    await expect(
      f.controller.command({
        type: 'set-context',
        discussionId,
        paths: [],
        attachmentIds: [],
        expectedContext: { paths: [], attachmentIds: [] },
      }),
    ).rejects.toThrow('Context changed')
    const next = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const other = next.discussions.find((item) => item.id !== discussionId)!
    await expect(
      f.controller.command({
        type: 'set-context',
        discussionId: other.id,
        paths: [],
        attachmentIds,
      }),
    ).rejects.toThrow()
    await f.controller.shutdown()
    const restored = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(restored)
    await restored.initialize()
    expect(await restored.readAttachment(discussionId, attachmentIds[0]!)).toMatchObject({
      content: 'Use this explicitly selected reference for the answer.',
    })
    await expect(restored.readAttachment(other.id, attachmentIds[0]!)).rejects.toThrow()
    await restored.command({ type: 'set-context', discussionId, paths: [], attachmentIds: [] })
    expect(restored.snapshot().discussions.find((item) => item.id === discussionId)).toMatchObject({
      contextFiles: [],
      contextAttachments: [],
    })
  })

  it('keeps the personal run isolated while opening a project and supports stopping it', async () => {
    const f = await personalFixture()
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = created.discussions[0]!.id
    const entered = deferred()
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      entered.resolve()
      await new Promise<void>((resolve) =>
        callbacks.signal!.addEventListener('abort', () => resolve(), { once: true }),
      )
    }
    await f.controller.command({ type: 'send', discussionId, content: 'Think about this idea' })
    await entered.promise
    const root = await makeRepository()
    const opened = await f.controller.openProject(root)
    expect(opened.activeProjectId).not.toBe(PERSONAL_SPACE_ID)
    expect(f.harness.calls[0]!.context.directory).toContain(
      join('scratch', 'personal', discussionId),
    )
    const recovered = await new WorkspaceStore(f.directory).load()
    expect(recovered.discussions[0]!.status).toBe('idle')
    await f.controller.command({ type: 'stop-discussion', discussionId })
    await idle(f.controller)
    expect(f.harness.aborts).toHaveLength(1)
    expect(f.controller.snapshot().activeProjectId).toBe(opened.activeProjectId)
    expect(f.controller.snapshot().agentRuns).toEqual([])
    const personal = await f.controller.command({ type: 'select-personal' })
    expect(personal.activeProjectId).toBeNull()
    expect(personal.personal!.team.members).toHaveLength(1)
  })

  it('reconstructs the personal scope instead of trusting a persisted source directory', async () => {
    const f = await personalFixture()
    await f.controller.shutdown()
    const store = new WorkspaceStore(f.directory)
    const state = await store.load()
    state.personal!.path = await makeRepository()
    state.personal!.scripts = { test: 'do-not-run' }
    await store.save(state)
    const inspect = vi.spyOn(projectFiles, 'inspectProject')
    const controller = new WorkspaceController(f.directory, new FakeHarness())
    controllers.push(controller)
    const restored = await controller.initialize()
    expect(restored.personal!.path).toBe(join(f.directory, 'scratch', 'personal'))
    expect(restored.personal!.scripts).toEqual({})
    expect(restored.personal!.workspace).toBeUndefined()
    expect(inspect).not.toHaveBeenCalled()
  })

  it('allows Skills, MCP and all built-in tools in Instant, and removes scratch storage with deleted chats', async () => {
    const f = await personalFixture()
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: PERSONAL_SPACE_ID,
    })
    const discussionId = created.discussions[0]!.id
    const skillDir = join(await temporaryDirectory(), 'instant-skill')
    await writeFile(join(skillDir, '..', 'noop.txt'), 'ok')
    const team = structuredClone(f.controller.snapshot().personal!.team)
    team.plugins.push({
      id: 'skill-instant',
      name: 'Instant Skill',
      type: 'skill',
      enabled: true,
      directory: skillDir,
    })
    team.members[0]!.plugins.push('skill-instant')
    team.members[0]!.tools = { builtins: ['fetch', 'git', 'shell', 'filesystem'] }
    await f.controller.command({
      type: 'save-team',
      projectId: PERSONAL_SPACE_ID,
      team,
      acknowledgePluginRisk: true,
    })
    const saved = f.controller.snapshot().personal!.team
    expect(saved.plugins.map((plugin) => plugin.id)).toEqual(['skill-instant'])
    expect(saved.members[0]!.tools?.builtins).toEqual(['fetch', 'git', 'shell', 'filesystem'])
    expect(
      f.controller
        .snapshot()
        .toolPolicies?.some(
          (policy) => policy.projectId === PERSONAL_SPACE_ID && policy.discussionId === null,
        ),
    ).toBe(true)

    await f.controller.command({
      type: 'send',
      discussionId,
      content: 'Write and run a helper script.',
    })
    await idle(f.controller)
    const paths = new StoragePaths(f.directory)
    const scratchDir = paths.discussionScratch(PERSONAL_SPACE_ID, discussionId)
    expect(f.harness.calls[0]!.context.directory).toBe(scratchDir)
    expect((await stat(scratchDir)).isDirectory()).toBe(true)

    await f.controller.command({ type: 'delete-discussion', discussionId })
    await expect(stat(paths.discussion(PERSONAL_SPACE_ID, discussionId))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(stat(scratchDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('defaults to no Skills or MCPs in Instant, persists explicit/Select-all choices, and releases unchecked items for library deletion', async () => {
    const root = await temporaryDirectory()
    const library = new PluginLibrary(root, undefined, testCredentialCipher())
    const controller = new WorkspaceController(root, new FakeHarness(), undefined, library)
    controllers.push(controller)
    await controller.initialize()

    const skillSource = join(await temporaryDirectory(), 'instant-default-skill')
    await mkdir(skillSource, { recursive: true })
    await writeFile(
      join(skillSource, 'SKILL.md'),
      '---\nname: Instant Default Skill\ndescription: Default skill.\n---\nUse it.\n',
    )
    const preview = await controller.previewSkills({ type: 'local', value: skillSource })
    const afterSkill = await controller.command({
      type: 'import-skills',
      previewId: preview.id,
      selected: [preview.skills[0]!.id],
    })
    const skillId = afterSkill.settings!.global.plugins[0]!.plugin.id

    const afterMcp = await controller.command({
      type: 'add-mcp-plugins',
      plugins: [
        {
          plugin: {
            id: 'mcp-enabled',
            name: 'Enabled MCP',
            type: 'mcp',
            enabled: true,
            transport: 'http',
            url: 'https://example.invalid/mcp',
            command: '',
            args: [],
            environment: [],
          },
          credentials: {},
        },
      ],
    })
    // Importing into Global Library does NOT auto-select capabilities in Instant.
    expect(
      effectivePluginIds(afterMcp.personal!.team, afterMcp.personal!.team.members[0]!).size,
    ).toBe(0)

    // Select all (use-library-plugins) enables them for Instant and persists across restart.
    const assigned = await controller.command({
      type: 'use-library-plugins',
      ids: [skillId, 'mcp-enabled'],
      target: { projectId: PERSONAL_SPACE_ID, memberId: afterMcp.personal!.team.members[0]!.id },
    })
    const selected = effectivePluginIds(
      assigned.personal!.team,
      assigned.personal!.team.members[0]!,
    )
    expect(selected.has(skillId)).toBe(true)
    expect(selected.has('mcp-enabled')).toBe(true)
    await controller.shutdown()

    const restored = new WorkspaceController(
      root,
      new FakeHarness(),
      undefined,
      new PluginLibrary(root, undefined, testCredentialCipher()),
    )
    controllers.push(restored)
    const reloaded = await restored.initialize()
    const reloadedSelected = effectivePluginIds(
      reloaded.personal!.team,
      reloaded.personal!.team.members[0]!,
    )
    expect(reloadedSelected.has(skillId)).toBe(true)
    expect(reloadedSelected.has('mcp-enabled')).toBe(true)

    // Active Instant usage blocks deleting from Global Library until unchecked.
    await expect(
      restored.command({ type: 'remove-library-plugin', id: 'mcp-enabled' }),
    ).rejects.toThrow('used by "Instant"')

    const deselectedTeam = structuredClone(reloaded.personal!.team)
    deselectedTeam.members[0] = assignPlugin(
      deselectedTeam,
      deselectedTeam.members[0]!,
      'mcp-enabled',
      false,
    )
    const afterUncheck = await restored.command({
      type: 'save-team',
      projectId: PERSONAL_SPACE_ID,
      team: deselectedTeam,
      acknowledgePluginRisk: true,
    })
    expect(afterUncheck.personal!.team.plugins.some((plugin) => plugin.id === 'mcp-enabled')).toBe(
      false,
    )
    await restored.command({ type: 'remove-library-plugin', id: 'mcp-enabled' })
    expect(
      restored
        .snapshot()
        .settings!.global.plugins.some((entry) => entry.plugin.id === 'mcp-enabled'),
    ).toBe(false)
  })
})
