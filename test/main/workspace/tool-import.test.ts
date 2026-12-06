import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeRepository, temporaryDirectory } from '../../support/project'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolSourceAdapter } from '../../../src/main/plugins/sources/base'
import { commandSchema } from '../../../src/shared/contracts'
import { mcpPluginSchema } from '../../../src/shared/plugin-library'

const controllers: WorkspaceController[] = []
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
  vi.restoreAllMocks()
})

async function fixture() {
  const root = await temporaryDirectory()
  const home = join(root, 'home')
  const data = join(root, 'data')
  const environment = {
    COPILOT_HOME: join(home, '.copilot'),
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    APPDATA: join(home, 'AppData', 'Roaming'),
  }
  await mkdir(environment.COPILOT_HOME, { recursive: true })
  const sourceEnvironment = { home, environment, platform: 'win32' as const }
  const controller = new WorkspaceController(
    data,
    undefined,
    undefined,
    undefined,
    sourceEnvironment,
  )
  controllers.push(controller)
  await controller.initialize()
  await controller.openProject(await makeRepository())
  const config = join(environment.COPILOT_HOME, 'mcp-config.json')
  await writeFile(
    config,
    JSON.stringify({
      mcpServers: {
        service: {
          command: 'node',
          env: { COHORT_TEST_IMPORT_TOKEN: 'synthetic-main-import-value' },
        },
      },
    }),
  )
  return { root, home, data, controller, config, sourceEnvironment }
}

describe('Tool import application boundary', () => {
  it('cancels the active source scan by its request token and leaves no persisted entries', async () => {
    const f = await fixture()
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    vi.spyOn(ToolSourceAdapter.prototype, 'scan').mockImplementation(
      (_source, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          entered()
        }),
    )
    const catalogue = await f.controller.discoverToolImportSources()
    const requestId = randomUUID()
    const sourceIds = catalogue.sources
      .filter((source) => source.location === f.config)
      .map((source) => source.id)
    const pending = f.controller.previewToolImport({ requestId, sourceIds })
    const cancelled = expect(pending).rejects.toThrow(/aborted/i)
    await started
    f.controller.cancelToolImport(requestId)
    await cancelled
    f.controller.cancelToolImport(requestId)
    expect(f.controller.snapshot().settings!.global.plugins).toHaveLength(0)
    expect(f.controller.snapshot().toolImportProgress).toBeNull()
  })

  it('refreshes the library after partial persistence and retries only unsaved entries', async () => {
    const f = await fixture()
    await writeFile(
      f.config,
      JSON.stringify({
        mcpServers: Object.fromEntries(
          Array.from({ length: 31 }, (_, index) => [`service-${index}`, { command: 'node' }]),
        ),
      }),
    )
    const catalogue = await f.controller.discoverToolImportSources()
    const sourceIds = catalogue.sources
      .filter((source) => source.location === f.config)
      .map((source) => source.id)
    const preview = await f.controller.previewToolImport({ requestId: randomUUID(), sourceIds })
    const add = PluginLibrary.prototype.add
    let batches = 0
    const spy = vi.spyOn(PluginLibrary.prototype, 'add').mockImplementation(async function (
      this: PluginLibrary,
      entries,
      credentials,
    ) {
      if (++batches === 2) throw new Error('Fixture second batch persistence failure.')
      await add.call(this, entries, credentials)
    })
    const input = {
      type: 'import-tool-capabilities' as const,
      previewId: preview.id,
      selected: preview.candidates.map((candidate) => candidate.id),
      copyConfiguredValues: [],
    }
    await expect(f.controller.command(input)).rejects.toThrow('30 imported')
    expect(f.controller.snapshot().settings!.global.plugins).toHaveLength(30)
    expect(f.controller.snapshot().toolImportProgress).toMatchObject({
      status: 'failed',
      imported: expect.any(Array),
    })
    expect(f.controller.snapshot().toolImportProgress!.imported).toHaveLength(30)
    spy.mockRestore()
    const next = await f.controller.command(input)
    expect(next.settings!.global.plugins).toHaveLength(31)
    expect(next.toolImportProgress).toMatchObject({
      status: 'complete',
      skipped: expect.any(Array),
    })
    expect(next.toolImportProgress!.imported).toHaveLength(1)
    expect(next.toolImportProgress!.skipped).toHaveLength(30)
  })

  it('imports library-only, preserves the entire Team and permissions, and persists metadata but not progress', async () => {
    const f = await fixture()
    vi.stubEnv('COHORT_TEST_IMPORT_TOKEN', undefined)
    const check = vi.spyOn(ToolServices.prototype, 'checkPlugin')
    try {
      const source = join(f.home, '.agents', 'skills', 'portable')
      await mkdir(join(source, 'scripts'), { recursive: true })
      await writeFile(
        join(source, 'SKILL.md'),
        '---\nname: portable\ndescription: Workspace import fixture.\n---\nInstructions.\n',
      )
      await writeFile(
        join(source, 'scripts', 'never-run.mjs'),
        'throw new Error("never execute while importing")\n',
      )
      const before = f.controller.snapshot().projects[0]!.team
      const catalogue = await f.controller.discoverToolImportSources(
        f.controller.snapshot().activeProjectId!,
      )
      const ids = catalogue.sources
        .filter(
          (source) =>
            source.status === 'detected' &&
            (source.location === f.config ||
              (source.toolId === 'codex' && source.location === join(f.home, '.agents', 'skills'))),
        )
        .map((source) => source.id)
      const preview = await f.controller.previewToolImport({
        requestId: randomUUID(),
        sourceIds: ids,
      })
      const input = {
        type: 'import-tool-capabilities' as const,
        previewId: preview.id,
        selected: preview.candidates.map((candidate) => candidate.id),
        copyConfiguredValues: [],
      }
      expect(
        commandSchema.safeParse({
          ...input,
          target: { projectId: f.controller.snapshot().activeProjectId!, memberId: 'coordinator' },
        }).success,
      ).toBe(false)
      const snapshot = await f.controller.command(input)
      expect(snapshot.toolImportProgress).toMatchObject({
        status: 'complete',
        imported: expect.any(Array),
      })
      expect(snapshot.toolImportProgress!.imported).toHaveLength(2)
      expect(snapshot.projects[0]!.team).toEqual(before)
      expect(check).not.toHaveBeenCalled()
      expect(
        snapshot.pluginChecks?.find((result) => result.status === 'configuration-required')
          ?.message,
      ).toContain('Configure')
      expect(await readFile(snapshot.settings!.globalPath, 'utf8')).not.toContain(
        'synthetic-main-import-value',
      )
      await f.controller.shutdown()
      const state = JSON.parse(await readFile(join(f.data, 'workspace.json'), 'utf8'))
      expect(state.version).toBe(2)
      expect(state.toolImportProgress).toBeUndefined()
      const restored = new WorkspaceController(
        f.data,
        undefined,
        undefined,
        undefined,
        f.sourceEnvironment,
      )
      controllers.push(restored)
      const next = await restored.initialize()
      expect(next.settings!.global.plugins).toEqual(snapshot.settings!.global.plugins)
      expect(next.projects[0]!.team).toEqual(before)
      expect(next.toolImportProgress).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects overlapping Plugin mutations throughout an awaited batch commit', async () => {
    const f = await fixture()
    const catalogue = await f.controller.discoverToolImportSources()
    const sourceIds = catalogue.sources
      .filter((source) => source.location === f.config)
      .map((source) => source.id)
    const preview = await f.controller.previewToolImport({ requestId: randomUUID(), sourceIds })
    let entered!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const add = PluginLibrary.prototype.add
    vi.spyOn(PluginLibrary.prototype, 'add').mockImplementation(async function (
      this: PluginLibrary,
      entries,
      credentials,
    ) {
      entered()
      await gate
      await add.call(this, entries, credentials)
    })
    const pending = f.controller.command({
      type: 'import-tool-capabilities',
      previewId: preview.id,
      selected: preview.candidates.map((candidate) => candidate.id),
      copyConfiguredValues: [],
    })
    await started
    try {
      const plugin = mcpPluginSchema.parse({
        id: randomUUID(),
        name: 'Concurrent',
        enabled: true,
        type: 'mcp',
        transport: 'stdio',
        command: 'node',
      })
      await expect(
        Promise.resolve().then(() =>
          f.controller.command({
            type: 'add-mcp-plugins',
            plugins: [{ plugin, credentials: {} }],
          }),
        ),
      ).rejects.toThrow('Plugin configuration is changing')
    } finally {
      release()
      await pending
    }
    expect(f.controller.snapshot().settings!.global.plugins).toHaveLength(1)
  })
})
