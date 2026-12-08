import { link, mkdir, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'
import { SessionFileStore } from '../../../src/main/tools/storage/session-files'
import { ToolServices } from '../../../src/main/tools/services'
import { ToolAgentRuntime } from '../../../src/main/tools/agent-runtime'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { createAgentRequest } from '../../../src/main/agents/configuration/request'
import { personalProject, PERSONAL_SPACE_ID } from '../../../src/shared/personal'
import { BUILTIN_PROVIDERS } from '../../../src/shared/tool-settings'
import type {
  AgentRequest,
  AgentRuntime,
} from '../../../src/main/agents/runtime/interfaces/runtime'
import type { AgentResult } from '../../../src/main/agents/runtime/interfaces/events'
import { temporaryDirectory } from '../../support/project'
import { invocation } from './test-support'

const okResult: AgentResult = {
  content: 'done',
  messages: [{ id: 'reply', content: 'done' }],
  reasoning: [],
  warnings: [],
}

describe('SessionFileStore and session scratch isolation', () => {
  it('stores scratch files physically separate from host session metadata and cleans both on session removal', async () => {
    const root = await temporaryDirectory()
    const paths = new StoragePaths(root)
    const store = new SessionFileStore(paths)
    const sessionId = toolSessionId('repo-1', 'disc-1')

    const written = await store.write(sessionId, 'notes/plan.md', '# Plan\nStep 1')
    expect(written.path).toBe('notes/plan.md')
    expect(written.absolutePath).toBe(
      join(paths.discussionScratch('repo-1', 'disc-1'), 'notes', 'plan.md'),
    )
    expect(written.absolutePath).not.toContain(paths.discussion('repo-1', 'disc-1'))

    const read = await store.read(sessionId, 'notes/plan.md')
    expect(read.content).toBe('# Plan\nStep 1')

    const listed = await store.list(sessionId)
    expect(listed.entries).toEqual([
      { path: 'notes', type: 'directory' },
      { path: 'notes/plan.md', type: 'file', bytes: Buffer.byteLength('# Plan\nStep 1', 'utf8') },
    ])

    await mkdir(paths.discussion('repo-1', 'disc-1'), { recursive: true })
    await writeFile(paths.history('repo-1', 'disc-1'), '{}')
    await new WorkspaceStore(root).removeSession('repo-1', 'disc-1')
    await expect(stat(paths.discussion('repo-1', 'disc-1'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(stat(paths.discussionScratch('repo-1', 'disc-1'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects path traversal, absolute paths, reserved names, symlinks and hard links', async () => {
    const root = await temporaryDirectory()
    const paths = new StoragePaths(root)
    const store = new SessionFileStore(paths)
    const sessionId = toolSessionId('repo-1', 'disc-safe')
    const scratchRoot = await store.ensureDirectory(sessionId)

    const outsideDir = await temporaryDirectory()
    const secretFile = join(outsideDir, 'secret.json')
    await writeFile(secretFile, '{"secret":"do-not-read"}')

    await symlink(
      outsideDir,
      join(scratchRoot, 'escape-dir'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await link(secretFile, join(scratchRoot, 'hardlinked.json'))

    for (const badPath of [
      '',
      '.',
      '..',
      '../tool-grants.json',
      'sub/../../tool-grants.json',
      '/etc/passwd',
      '\\Windows\\win.ini',
      'C:\\secret.txt',
      'C:relative.txt',
      'bad\0name.txt',
      'CON',
      'sub/nul.txt',
      'trailing.',
      'trailing ',
      'escape-dir/secret.json',
      'escape-dir/new.txt',
      'hardlinked.json',
    ]) {
      await expect(store.write(sessionId, badPath, 'x')).rejects.toThrow()
      await expect(store.read(sessionId, badPath)).rejects.toThrow()
    }

    expect(await store.list(sessionId)).toMatchObject({ entries: [] })
    await expect(store.delete(sessionId, 'escape-dir')).rejects.toThrow(/Symbolic links/)
  })

  it('enforces file-size, file-count and total-session quotas', async () => {
    const root = await temporaryDirectory()
    const store = new SessionFileStore(new StoragePaths(root), {
      maxFileBytes: 10,
      maxSessionBytes: 15,
      maxFiles: 2,
      maxPathLength: 100,
      maxDepth: 4,
    })
    const sessionId = toolSessionId(PERSONAL_SPACE_ID, 'disc-quota')

    await expect(store.write(sessionId, 'big.txt', '01234567890')).rejects.toThrow(/file limit/)
    await store.write(sessionId, 'a.txt', '12345678')
    await store.write(sessionId, 'b.txt', '123456')
    await expect(store.write(sessionId, 'c.txt', 'x')).rejects.toThrow(/2 scratch files/)
    await expect(store.write(sessionId, 'b.txt', '12345678')).rejects.toThrow(/quota/)

    expect(await store.delete(sessionId, 'a.txt')).toEqual({ path: 'a.txt', deleted: true })
    await store.write(sessionId, 'c.txt', '12345678')
    expect((await store.read(sessionId, 'c.txt')).content).toBe('12345678')
  })

  it('writes a script to session scratch and executes it via approved shell with COHORT_SESSION_DIR', async () => {
    const root = await temporaryDirectory()
    const workspaceDir = await temporaryDirectory()
    const backend: AgentRuntime = {
      kind: 'fixture',
      connect: vi.fn(),
      invoke: vi.fn(async () => okResult),
      abort: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    }
    const services = new ToolServices(root)
    const runtime = new ToolAgentRuntime(backend, services)
    const sessionId = toolSessionId(PERSONAL_SPACE_ID, 'disc-script')
    const scratchDir = await services.sessionFiles.ensureDirectory(sessionId)

    const request: AgentRequest = {
      key: 'instant-script',
      agent: { id: 'coordinator', concurrencyKey: 'personal:coordinator', model: null },
      directory: scratchDir,
      systemPrompt: 'Fixture',
      prompt: 'run script',
      history: '',
      sessionContext: 'ctx',
      plugins: [],
      tools: [],
      access: { readOnly: false, scope: [], allowedHostTools: [] },
      tooling: {
        sessionId,
        projectId: PERSONAL_SPACE_ID,
        settings: { builtins: ['shell'], permissions: {} },
        enabled: true,
      },
    }

    const ask = vi.fn(async () => ({ approved: true, answer: '' }))
    vi.mocked(backend.invoke).mockImplementationOnce(async ({ tools }) => {
      const write = tools.find((tool) => tool.name === 'session_file_write')!.handler!
      const shell = tools.find((tool) => tool.name === 'shell')!.handler!
      const read = tools.find((tool) => tool.name === 'session_file_read')!.handler!

      const script = [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const dir = process.env.COHORT_SESSION_DIR;',
        'fs.writeFileSync(path.join(dir, "out.txt"), "hello-from-scratch");',
        'console.log("RAN_OK:" + dir);',
      ].join('\n')

      const written = await write({ path: 'helper.cjs', content: script }, invocation())
      expect(written).toMatchObject({ status: 'success' })
      const writtenPayload = JSON.parse(
        (written as { content: [{ type: 'text'; text: string }] }).content[0].text,
      ) as { absolutePath: string }
      const scriptPath = writtenPayload.absolutePath

      const executed = await shell(
        { command: `"${process.execPath}" "${scriptPath}"` },
        invocation(),
      )
      expect(executed).toMatchObject({
        status: 'success',
        structuredContent: { exitCode: 0 },
      })
      const output = await read({ path: 'out.txt' }, invocation())
      expect(output).toMatchObject({ status: 'success' })
      expect(
        JSON.parse((output as { content: [{ type: 'text'; text: string }] }).content[0].text),
      ).toMatchObject({ content: 'hello-from-scratch' })
      return okResult
    })

    try {
      await runtime.invoke(request, { ask })
      expect(ask).toHaveBeenCalledTimes(1)

      // In readOnly mode, mutating session file tools are withheld.
      vi.mocked(backend.invoke).mockImplementationOnce(async ({ tools }) => {
        const names = tools.map((tool) => tool.name)
        expect(names).toContain('session_file_list')
        expect(names).toContain('session_file_read')
        expect(names).not.toContain('session_file_write')
        expect(names).not.toContain('session_file_delete')
        return okResult
      })
      await runtime.invoke({
        ...request,
        directory: workspaceDir,
        access: { ...request.access, readOnly: true },
      })
    } finally {
      await runtime.stop()
    }
  })

  it('enables tooling and all built-ins in createAgentRequest for Instant', () => {
    const project = personalProject('/tmp/scratch/personal')
    project.team.plugins.push({
      id: 'skill-a',
      name: 'Skill A',
      type: 'skill',
      enabled: true,
      directory: '/tmp/skills/a',
    })
    project.team.members[0]!.plugins.push('skill-a')
    const req = createAgentRequest(
      {
        key: 'k',
        project,
        member: project.team.members[0]!,
        directory: '/tmp/scratch/personal/d1',
        readOnly: false,
        history: [],
        knowledge: [],
        sessionId: toolSessionId(PERSONAL_SPACE_ID, 'd1'),
      },
      'hi',
      [],
    )
    expect(req.tooling?.enabled).toBe(true)
    expect(req.tooling?.settings.builtins).toEqual([...BUILTIN_PROVIDERS])
    expect(req.plugins.map((p) => p.id)).toEqual(['skill-a'])
    expect(req.systemPrompt).toContain('session_file_write')
    expect(req.systemPrompt).toContain('/tmp/scratch/personal/d1')
  })
})
