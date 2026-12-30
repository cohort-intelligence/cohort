import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentPermissionRequest as PermissionRequest } from '../../../src/main/agents/runtime/interfaces/permissions'
import { describe, expect, it, vi } from 'vitest'
import { confinedPath, decidePermission } from '../../../src/main/approvals/permissions'
import { temporaryDirectory } from '../../support/project'

describe('native permission gateway', () => {
  it('keeps Coordinator member calls read-only and preserves managed human permission and MCP denials', async () => {
    const directory = await temporaryDirectory()
    const ask = vi.fn().mockResolvedValue({ approved: false, answer: '' })
    const context = {
      directory,
      readOnly: true,
      scope: [],
      mcpServers: ['external'],
      customTools: ['call_agent', 'team_meeting'],
    }
    for (const toolName of ['call_agent', 'team_meeting']) {
      expect(
        await decidePermission(
          context,
          {
            kind: 'custom-tool',
            toolName: `custom:${toolName}`,
            toolDescription: 'Read-only orchestration',
          },
          ask,
        ),
      ).toEqual({ kind: 'approve-once' })
      expect(
        await decidePermission(
          context,
          {
            kind: 'custom-tool',
            toolName,
            toolDescription: 'Managed orchestration',
            managedApprovalRequired: true,
          },
          ask,
        ),
      ).toMatchObject({ kind: 'reject' })
    }
    expect(ask).toHaveBeenCalledTimes(2)
    expect(
      await decidePermission(
        context,
        {
          kind: 'mcp',
          serverName: 'external',
          toolName: 'read_anywhere',
          args: {},
        } as PermissionRequest,
        ask,
      ),
    ).toMatchObject({ kind: 'reject' })
    expect(
      await decidePermission(
        context,
        {
          kind: 'shell',
          fullCommandText: 'echo no',
          intention: 'Run',
        } as PermissionRequest,
        ask,
      ),
    ).toMatchObject({ kind: 'reject' })
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('confines native reads, including escaped separators and resolved paths', async () => {
    const directory = await temporaryDirectory()
    const ask = vi.fn()
    const context = { directory, readOnly: true, scope: [], mcpServers: [] }
    for (const path of [
      '..\\outside.txt',
      '../outside.txt',
      '.git\\config',
      'file:///outside.txt',
    ]) {
      expect(
        await decidePermission(context, { kind: 'read', path, intention: 'read' }, ask),
      ).toMatchObject({ kind: 'reject' })
    }
    expect(
      await decidePermission(
        context,
        {
          kind: 'read',
          path: 'inside.txt',
          resolvedPath: join(directory, '..', 'outside.txt'),
          intention: 'read',
        },
        ask,
      ),
    ).toMatchObject({ kind: 'reject' })
    expect(ask).not.toHaveBeenCalled()
    await writeFile(join(directory, 'inside.txt'), 'hello')
    expect(
      await decidePermission(context, { kind: 'read', path: 'inside.txt', intention: 'read' }, ask),
    ).toEqual({ kind: 'approve-once' })
  })

  it('rejects symlink escapes even for non-existing descendants', async () => {
    const directory = await temporaryDirectory()
    const outside = await temporaryDirectory()
    await symlink(
      outside,
      join(directory, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(confinedPath(directory, 'escape\\new.txt')).rejects.toThrow('symbolic link')
  })

  it('rejects Git metadata aliases and canonical out-of-scope write targets', async () => {
    const directory = await temporaryDirectory()
    await mkdir(join(directory, '.git'))
    await mkdir(join(directory, 'outside-scope'))
    await mkdir(join(directory, 'src'))
    await symlink(
      join(directory, '.git'),
      join(directory, 'metadata-alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await symlink(
      join(directory, 'outside-scope'),
      join(directory, 'src', 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(confinedPath(directory, 'metadata-alias\\config')).rejects.toThrow('Git metadata')
    const ask = vi.fn()
    expect(
      await decidePermission(
        {
          directory,
          readOnly: false,
          scope: ['src'],
          mcpServers: [],
        },
        { kind: 'write', fileName: 'src/alias/new.ts', intention: 'edit' } as PermissionRequest,
        ask,
      ),
    ).toMatchObject({ kind: 'reject' })
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks for managed reads and displays sandbox escalation accurately', async () => {
    const directory = await temporaryDirectory()
    const context = { directory, readOnly: true, scope: [], mcpServers: [] }
    const ask = vi.fn().mockResolvedValue({ approved: false, answer: '' })
    expect(
      await decidePermission(
        context,
        { kind: 'read', path: '.', intention: 'inspect', managedApprovalRequired: true },
        ask,
      ),
    ).toMatchObject({ kind: 'reject' })
    expect(ask).toHaveBeenCalledOnce()
    await decidePermission(
      { ...context, readOnly: false },
      {
        kind: 'shell',
        fullCommandText: 'echo hello',
        intention: 'greet',
        requestSandboxBypass: true,
        requestSandboxPermissive: true,
        requestSandboxBypassReason: 'retry blocked command',
      } as PermissionRequest,
      ask,
    )
    expect(ask.mock.lastCall?.[0].detail).toContain('network restrictions remain')
    expect(ask.mock.lastCall?.[0].detail).not.toContain('may run outside the runtime sandbox')
  })

  it('normalizes Windows-style task scope and rejects out-of-scope edits', async () => {
    const directory = await temporaryDirectory()
    await mkdir(join(directory, 'src'))
    const ask = vi.fn().mockResolvedValue({ approved: true, answer: '' })
    const context = { directory, readOnly: false, scope: ['src\\feature.ts'], mcpServers: [] }
    const write = (fileName: string) =>
      ({ kind: 'write', fileName, intention: 'edit' }) as PermissionRequest
    expect(await decidePermission(context, write('src\\feature.ts'), ask)).toEqual({
      kind: 'approve-once',
    })
    expect(await decidePermission(context, write('src/other.ts'), ask)).toMatchObject({
      kind: 'reject',
    })
    expect(ask).toHaveBeenCalledOnce()
  })

  it('never authorizes native writes, shell or MCP in read-only mode', async () => {
    const directory = await temporaryDirectory()
    const ask = vi.fn()
    const context = {
      directory,
      readOnly: true,
      scope: [],
      mcpServers: ['configured'],
      customTools: ['run_project_check'],
    }
    for (const request of [
      { kind: 'write', fileName: 'a.ts', intention: 'edit' },
      { kind: 'shell', fullCommandText: 'echo hi', intention: 'check' },
      { kind: 'mcp', serverName: 'configured', toolName: 'write' },
      { kind: 'unsupported', capability: 'memory' },
    ] as PermissionRequest[]) {
      expect(await decidePermission(context, request, ask)).toMatchObject({ kind: 'reject' })
    }
    expect(ask).not.toHaveBeenCalled()
  })

  it('dispatches trusted checks to the boundary-owning host but still asks for managed approval', async () => {
    const directory = await temporaryDirectory()
    const context = {
      directory,
      readOnly: true,
      scope: [],
      mcpServers: [],
      customTools: ['run_project_check'],
    }
    const ask = vi.fn().mockResolvedValue({ approved: false, answer: '' })
    const request: PermissionRequest = {
      kind: 'custom-tool',
      toolName: 'custom:run_project_check',
      toolDescription: 'Approved isolated task check',
    }
    expect(await decidePermission(context, request, ask)).toEqual({ kind: 'approve-once' })
    expect(ask).not.toHaveBeenCalled()
    expect(
      await decidePermission(context, { ...request, managedApprovalRequired: true }, ask),
    ).toMatchObject({ kind: 'reject' })
    expect(ask).toHaveBeenCalledOnce()
  })

  it.each([
    'name_discussion',
    'list_agent_capabilities',
    'create_agent',
    'add_agent_from_library',
    'propose_agent_template',
    'update_agent',
    'remove_agent',
    'escalate_to_coordinator',
  ])(
    'dispatches registered %s to its host approval boundary in read-only mode',
    async (toolName) => {
      const directory = await temporaryDirectory()
      const context = {
        directory,
        readOnly: true,
        scope: [],
        mcpServers: [],
        customTools: [toolName],
      }
      const ask = vi.fn().mockResolvedValue({ approved: false, answer: '' })
      const request: PermissionRequest = {
        kind: 'custom-tool',
        toolName: `custom:${toolName}`,
        toolDescription: 'Project coordination',
      }
      expect(await decidePermission(context, request, ask)).toEqual({ kind: 'approve-once' })
      expect(ask).not.toHaveBeenCalled()
      expect(await decidePermission(context, { ...request, toolName }, ask)).toEqual({
        kind: 'approve-once',
      })
      expect(
        await decidePermission(context, { ...request, managedApprovalRequired: true }, ask),
      ).toMatchObject({ kind: 'reject' })
      expect(ask).toHaveBeenCalledOnce()
    },
  )

  it('rejects unregistered coordination tools and registered writable tools in read-only mode', async () => {
    const directory = await temporaryDirectory()
    const context = {
      directory,
      readOnly: true,
      scope: [],
      mcpServers: [],
      customTools: ['write_project'],
    }
    const ask = vi.fn()
    for (const toolName of [
      'name_discussion',
      'list_agent_capabilities',
      'create_agent',
      'add_agent_from_library',
      'propose_agent_template',
      'update_agent',
      'remove_agent',
      'escalate_to_coordinator',
      'write_project',
    ]) {
      expect(
        await decidePermission(
          context,
          {
            kind: 'custom-tool',
            toolName,
            toolDescription: 'Untrusted capability',
          },
          ask,
        ),
      ).toMatchObject({ kind: 'reject' })
    }
    expect(ask).not.toHaveBeenCalled()
  })
})
