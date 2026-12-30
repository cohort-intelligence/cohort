import type { SessionEvent } from '@github/copilot-sdk'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../../../support/project'
import type { HarnessTools } from '../../../../../src/main/agents/interfaces/invocation'
import { callbacks, sdk, setup } from './test-support'

describe('Copilot adapter permissions', () => {
  it('makes pre-tool and permission failures visible and leaves native approvals intact', async () => {
    const { harness, context } = await setup()
    const current = callbacks()
    sdk.send = async () => {
      const config = sdk.configs[0]!
      const hook = (toolName: string, toolArgs: unknown) =>
        config.hooks!.onPreToolUse!(
          {
            toolName,
            toolArgs,
            sessionId: 'session',
            timestamp: new Date(),
            workingDirectory: context.directory,
          },
          { sessionId: 'session' },
        )
      expect(await hook('builtin:view', { path: '.' })).toEqual({})
      expect(await hook('builtin:view', { paths: ['..\\escape'] })).toMatchObject({
        permissionDecision: 'deny',
      })
      expect(await hook('builtin:bash', { command: 'echo hi' })).toMatchObject({
        permissionDecision: 'deny',
      })
      expect(await hook('custom:run_project_check', {})).toEqual({})
      vi.mocked(current.ask).mockRejectedValueOnce(new Error('Approval UI unavailable'))
      expect(
        await config.onPermissionRequest!(
          {
            kind: 'read',
            path: '.',
            intention: 'read',
            managedApprovalRequired: true,
            toolCallId: 'read-call',
          },
          { sessionId: 'session' },
        ),
      ).toMatchObject({ kind: 'reject', feedback: 'Approval UI unavailable' })
      sdk.listener?.({
        type: 'tool.execution_complete',
        data: { toolCallId: 'read-call', success: false },
      } as SessionEvent)
    }
    await harness.run(context, 'hello', [{ name: 'run_project_check', handler: vi.fn() }], current)
    const events = vi.mocked(current.event).mock.calls.map(([event]) => event)
    expect(
      events.filter((event) => event.type === 'activity' && event.status === 'denied'),
    ).toHaveLength(4)
    expect(sdk.configs[0]!.availableTools).not.toContain('builtin:bash')
    await harness.stop()
  })

  it('dispatches coordinator startup and member escalation tools without native shell access', async () => {
    const { harness, context } = await setup()
    const names = [
      'name_discussion',
      'list_agent_capabilities',
      'create_agent',
      'add_agent_from_library',
      'propose_agent_template',
      'update_agent',
      'remove_agent',
      'escalate_to_coordinator',
      'call_agent',
      'team_meeting',
    ]
    const handlers = names.map((name) => vi.fn(async () => `${name} handled`))
    const hostTools: HarnessTools = names.map((name, index) => ({ name, handler: handlers[index] }))
    sdk.send = async () => {
      const config = sdk.configs.at(-1)!
      for (const name of names) {
        expect(config.availableTools).toContain(`custom:${name}`)
        expect(
          await config.hooks!.onPreToolUse!(
            {
              toolName: `custom:${name}`,
              toolArgs: {},
              sessionId: 'session',
              timestamp: new Date(),
              workingDirectory: context.directory,
            },
            { sessionId: 'session' },
          ),
        ).toEqual({})
        const tool = config.tools!.find((item) => item.name === name)!
        expect(
          await tool.handler!(
            {},
            {
              sessionId: 'session',
              toolCallId: name,
              toolName: name,
              arguments: {},
            },
          ),
        ).toBe(`${name} handled`)
      }
      expect(config.availableTools).not.toContain('builtin:bash')
    }
    await harness.run(context, 'startup', hostTools, callbacks())
    expect(handlers.every((handler) => handler.mock.calls.length === 1)).toBe(true)
    await harness.stop()
  })

  it('blocks recursive native searches across escaping links', async () => {
    const { harness, context } = await setup()
    const outside = await temporaryDirectory()
    await symlink(
      outside,
      join(context.directory, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    sdk.send = async () => {
      expect(
        await sdk.configs[0]!.hooks!.onPreToolUse!(
          {
            toolName: 'builtin:grep',
            toolArgs: { pattern: 'hello' },
            sessionId: 'session',
            timestamp: new Date(),
            workingDirectory: context.directory,
          },
          { sessionId: 'session' },
        ),
      ).toMatchObject({ permissionDecision: 'deny' })
    }
    await harness.run(context, 'hello', [], callbacks())
    await harness.stop()
  })
})
