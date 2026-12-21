import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { OperationRegistry } from '../../../src/main/agents/operations'
import { ApprovalBroker } from '../../../src/main/approvals/approval-broker'
import { toolProjectId, toolSessionId } from '../../../src/main/storage/paths'
import { toolIdentity } from '../../../src/main/tools/permissions'
import { ToolRuntime } from '../../../src/main/tools/runtime'
import { ToolGrantStore } from '../../../src/main/tools/storage/grants'
import { fixtureTool, invocation, toolFixture } from './test-support'

async function approvalFixture() {
  const fixture = await toolFixture()
  fixture.context.projectId = 'project'
  const registry = new OperationRegistry({
    requireOpen: () => {},
    storageError: () => null,
  })
  const operation = registry.create('project', 'discussion')
  const broker = new ApprovalBroker(
    (id) => registry.has(id),
    () => {},
  )
  fixture.context.ask = (prompt) => broker.ask(operation, 'run', 'agent', prompt)
  return { ...fixture, broker, operation }
}

describe('Tool permission modes', () => {
  it('runs auto without confirmation and hides deny tools', async () => {
    const { runtime, context } = await toolFixture()
    const tool = fixtureTool()
    const managed = runtime.wrap(tool, context)!
    const result = await managed.handler!({ different: true }, invocation())
    expect(result).toMatchObject({ status: 'success' })
    expect(context.ask).not.toHaveBeenCalled()
    context.permissions[tool.id] = 'deny'
    expect(runtime.wrap(tool, context)).toBeUndefined()
    expect(await managed.handler!({}, invocation())).toMatchObject({ status: 'denied' })
    expect(tool.handler).toHaveBeenCalledOnce()
  })

  it('asks for every ask-mode call and does not execute a declined call', async () => {
    const { runtime, context } = await toolFixture()
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const managed = runtime.wrap(tool, context)!
    vi.mocked(context.ask!).mockResolvedValueOnce({ approved: false, answer: '' })
    expect(await managed.handler!({}, invocation())).toMatchObject({ status: 'denied' })
    expect(tool.handler).not.toHaveBeenCalled()
    await managed.handler!({}, invocation())
    await managed.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(3)
    expect(tool.handler).toHaveBeenCalledTimes(2)
  })

  it('persists ask_once by application session and tool identity, ignoring arguments and SDK sessions', async () => {
    const { runtime, context, paths, results } = await toolFixture()
    const tool = fixtureTool({ defaultPermission: 'ask_once' })
    await runtime.wrap(tool, context)!.handler!({ first: true }, invocation())
    await runtime.wrap(tool, context)!.handler!(
      { second: true },
      { ...invocation(), sessionId: 'recreated-sdk-session' },
    )
    expect(context.ask).toHaveBeenCalledOnce()
    const restarted = new ToolRuntime(results, new ToolGrantStore(paths))
    await restarted.wrap(tool, context)!.handler!({ afterRestart: true }, invocation())
    expect(context.ask).toHaveBeenCalledOnce()
    await restarted.wrap(tool, {
      ...context,
      sessionId: toolSessionId('project', 'another-conversation'),
    })!.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(2)
    await restarted.wrap({ ...tool, identity: 'provider-changed' }, context)!.handler!(
      {},
      invocation(),
    )
    expect(context.ask).toHaveBeenCalledTimes(3)
  })

  it('coalesces concurrent first approvals and permits revocation', async () => {
    const { runtime, context, grants } = await toolFixture()
    let approve!: (answer: { approved: boolean; answer: string }) => void
    vi.mocked(context.ask!).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          approve = resolve
        }),
    )
    const managed = runtime.wrap(fixtureTool({ defaultPermission: 'ask_once' }), context)!
    const first = managed.handler!({ first: true }, invocation())
    const second = managed.handler!({ second: true }, invocation())
    await vi.waitFor(() => expect(context.ask).toHaveBeenCalledOnce())
    approve({ approved: true, answer: '' })
    await Promise.all([first, second])
    expect(context.ask).toHaveBeenCalledOnce()
    await grants.revoke(context.sessionId)
    await managed.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(2)
  })

  it('does not retain denied, revoked-during-approval or cancelled approvals', async () => {
    const { runtime, context, controller, grants } = await toolFixture()
    const tool = fixtureTool({ defaultPermission: 'ask_once' })
    const managed = runtime.wrap(tool, context)!
    vi.mocked(context.ask!).mockResolvedValueOnce({ approved: false, answer: '' })
    await managed.handler!({}, invocation())
    let approve!: (answer: { approved: boolean; answer: string }) => void
    vi.mocked(context.ask!).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          approve = resolve
        }),
    )
    const pending = managed.handler!({}, invocation())
    await vi.waitFor(() => expect(context.ask).toHaveBeenCalledTimes(2))
    await grants.revoke(context.sessionId)
    approve({ approved: true, answer: '' })
    expect(await pending).toMatchObject({ status: 'denied' })
    vi.mocked(context.ask!).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          approve = resolve
        }),
    )
    const cancelled = managed.handler!({}, invocation())
    const rejected = expect(cancelled).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(context.ask).toHaveBeenCalledTimes(3))
    controller.abort()
    await rejected
    approve({ approved: true, answer: '' })
    const next = runtime.wrap(tool, { ...context, signal: new AbortController().signal })!
    await next.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(4)
  })

  it.each(['once', 'discussion', 'project'] as const)(
    'honors an explicit %s scope without widening it',
    async (scope) => {
      const { runtime, context } = await toolFixture()
      context.projectId = 'project'
      vi.mocked(context.ask!).mockResolvedValue({ approved: true, answer: '', scope })
      const tool = fixtureTool({ defaultPermission: 'ask' })
      await runtime.wrap(tool, context)!.handler!({ first: true }, invocation())
      await runtime.wrap(tool, context)!.handler!({ differentArguments: true }, invocation())
      expect(context.ask).toHaveBeenCalledTimes(scope === 'once' ? 2 : 1)
      await runtime.wrap(tool, {
        ...context,
        sessionId: toolSessionId('project', 'other-discussion'),
      })!.handler!({}, invocation())
      expect(context.ask).toHaveBeenCalledTimes(
        scope === 'once' ? 3 : scope === 'discussion' ? 2 : 1,
      )
      await runtime.wrap(tool, {
        ...context,
        projectId: 'other-project',
        sessionId: toolSessionId('other-project', 'other-project-discussion'),
      })!.handler!({}, invocation())
      expect(context.ask).toHaveBeenCalledTimes(
        scope === 'once' ? 4 : scope === 'discussion' ? 3 : 2,
      )
    },
  )

  it('restores project grants after restart, validates tool identities and supports revocation', async () => {
    const { runtime, context, paths, results, grants } = await toolFixture()
    context.projectId = 'project'
    vi.mocked(context.ask!).mockResolvedValue({ approved: true, answer: '', scope: 'project' })
    const tool = fixtureTool({ defaultPermission: 'ask' })
    await runtime.wrap(tool, context)!.handler!({}, invocation())
    vi.mocked(context.activity).mockClear()
    const restarted = new ToolRuntime(results, new ToolGrantStore(paths))
    const other = { ...context, sessionId: toolSessionId('project', 'another-discussion') }
    await restarted.wrap(tool, other)!.handler!({ afterRestart: true }, invocation())
    expect(context.ask).toHaveBeenCalledOnce()
    expect(context.activity).toHaveBeenCalledTimes(2)
    expect(context.activity).toHaveBeenNthCalledWith(
      1,
      'managed:call',
      tool.id,
      '',
      'running',
      expect.objectContaining({ toolAuthorization: 'project' }),
    )
    const changed = { ...tool, identity: 'changed-provider' }
    await restarted.wrap(changed, other)!.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(2)
    await restarted.wrap({ ...changed, parameters: { type: 'string' } }, other)!.handler!(
      'changed-schema',
      invocation(),
    )
    expect(context.ask).toHaveBeenCalledTimes(3)
    await grants.revoke(toolProjectId('project'), tool.id)
    await restarted.wrap(tool, other)!.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(4)
  })

  it('applies live mode changes to already-wrapped tools without overriding Deny', async () => {
    const { runtime, context, grants } = await toolFixture()
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const wrapped = runtime.wrap(tool, context)!
    await grants.setMode(context.sessionId, 'allow_all')
    await wrapped.handler!({}, invocation())
    expect(context.ask).not.toHaveBeenCalled()
    expect(context.activity).toHaveBeenCalledTimes(2)
    expect(context.activity).toHaveBeenNthCalledWith(
      1,
      'managed:call',
      tool.id,
      '',
      'running',
      expect.objectContaining({ toolAuthorization: 'allow_all' }),
    )
    expect(context.activity).toHaveBeenNthCalledWith(
      2,
      'managed:call',
      tool.id,
      '',
      'complete',
      expect.objectContaining({ toolResult: expect.any(String) }),
    )
    context.permissions[tool.id] = 'deny'
    expect(await wrapped.handler!({}, invocation())).toMatchObject({ status: 'denied' })
    expect(tool.handler).toHaveBeenCalledOnce()
    delete context.permissions[tool.id]
    await grants.setMode(context.sessionId, 'manual')
    await wrapped.handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledOnce()
    await runtime.wrap(tool, { ...context, sessionId: toolSessionId('project', 'new-discussion') })!
      .handler!({}, invocation())
    expect(context.ask).toHaveBeenCalledTimes(2)
  })

  it('does not share a one-call decision between concurrent ask_once invocations', async () => {
    const { runtime, context, grants } = await toolFixture()
    let approve!: (answer: { approved: boolean; answer: string; scope: 'once' }) => void
    vi.mocked(context.ask!)
      .mockResolvedValue({ approved: true, answer: '', scope: 'once' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            approve = resolve
          }),
      )
    const tool = fixtureTool({ defaultPermission: 'ask_once' })
    const wrapped = runtime.wrap(tool, context)!
    const first = wrapped.handler!({ first: true }, invocation())
    const second = wrapped.handler!({ second: true }, invocation())
    await vi.waitFor(() => expect(context.ask).toHaveBeenCalledOnce())
    approve({ approved: true, answer: '', scope: 'once' })
    await Promise.all([first, second])
    expect(context.ask).toHaveBeenCalledTimes(2)
    expect((await grants.inspect(context.sessionId, tool.id, toolIdentity(tool))).approved).toBe(
      false,
    )
  })

  it('uses a matching SDK preflight approval only for the exact tool call and arguments', async () => {
    const { runtime, context } = await toolFixture()
    context.approvedCalls = new Map()
    vi.mocked(context.ask!).mockResolvedValue({ approved: true, answer: '', scope: 'once' })
    const tool = fixtureTool({ defaultPermission: 'ask' })
    await runtime.authorize(tool, { exact: true }, context, {
      required: true,
      preflight: true,
      toolCallId: 'call',
    })
    await runtime.wrap(tool, context)!.handler!({ exact: true }, invocation())
    expect(context.ask).toHaveBeenCalledOnce()
    await runtime.wrap(tool, context)!.handler!({ different: true }, invocation())
    expect(context.ask).toHaveBeenCalledTimes(2)
  })

  it('carries policy authorization from preflight to a failed tool call without creating a completion record', async () => {
    const { runtime, context } = await toolFixture()
    context.approvedCalls = new Map()
    const tool = fixtureTool({
      handler: async () => {
        throw new Error('Lookup failed')
      },
    })
    context.permissions[tool.id] = 'auto'
    const args = { query: 'example' }
    await expect(
      runtime.authorize(tool, args, context, {
        required: true,
        preflight: true,
        toolCallId: 'call',
      }),
    ).resolves.toBe(true)
    expect(context.activity).not.toHaveBeenCalled()
    expect(await runtime.wrap(tool, context)!.handler!(args, invocation())).toMatchObject({
      status: 'error',
    })
    expect(context.ask).not.toHaveBeenCalled()
    expect(context.activity).toHaveBeenCalledTimes(2)
    expect(context.activity).toHaveBeenNthCalledWith(
      1,
      'managed:call',
      tool.id,
      '',
      'running',
      expect.objectContaining({ toolAuthorization: 'auto' }),
    )
    expect(context.activity).toHaveBeenNthCalledWith(
      2,
      'managed:call',
      tool.id,
      '',
      'failed',
      expect.objectContaining({ toolResult: expect.stringContaining('Lookup failed') }),
    )
  })

  it('releases managed tool requests after Allow all without answering questions or unmanaged runtime permissions', async () => {
    const { runtime, context, grants, broker, operation } = await approvalFixture()
    const first = runtime.wrap(fixtureTool({ defaultPermission: 'ask' }), context)!.handler!(
      {},
      invocation(),
    )
    const second = runtime.wrap(
      fixtureTool({ id: 'fixture/other', name: 'other', defaultPermission: 'ask' }),
      context,
    )!.handler!({}, invocation('other'))
    const question = broker.ask(operation, 'question', 'agent', {
      title: 'Choose a destination',
      detail: '',
      choices: ['source'],
    })
    const permission = broker.ask(operation, 'runtime-permission', 'agent', {
      title: 'Runtime permission',
      detail: '',
    })
    await vi.waitFor(() => expect(broker.size).toBe(4))
    await grants.setMode(context.sessionId, 'allow_all')
    await broker.reconsider()
    expect(await first).toMatchObject({ status: 'success' })
    expect(await second).toMatchObject({ status: 'success' })
    expect(broker.snapshot().map((request) => request.title)).toEqual([
      'Choose a destination',
      'Runtime permission',
    ])
    await expect(
      broker.respond(broker.snapshot()[0]!.id, true, 'source', 'project'),
    ).rejects.toThrow('does not support')
    broker.release(operation.id)
    await Promise.all([question, permission])
  })

  it('refuses tool authorization hooks on a user question', async () => {
    const { broker, operation } = await approvalFixture()
    expect(() =>
      broker.ask(operation, 'run', 'agent', {
        title: 'Choose a destination',
        detail: '',
        choices: ['source'],
        toolApproval: {
          request: {
            toolId: 'fixture/lookup',
            identity: 'fixture',
            scopes: ['once'],
            defaultScope: 'once',
          },
          resolve: async (answer) => answer,
          evaluate: async () => undefined,
        },
      }),
    ).toThrow('Tool authorization cannot be attached to a question')
    expect(broker.size).toBe(0)
  })

  it('keeps approval pending on grant persistence failure and permits a one-call retry', async () => {
    const { runtime, context, grants, broker } = await approvalFixture()
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const pending = runtime.wrap(tool, context)!.handler!({}, invocation())
    await vi.waitFor(() => expect(broker.size).toBe(1))
    vi.spyOn(grants, 'approve').mockRejectedValueOnce(new Error('Grant storage unavailable'))
    const id = broker.snapshot()[0]!.id
    await expect(broker.respond(id, true, '', 'project')).rejects.toThrow(
      'Grant storage unavailable',
    )
    expect(broker.size).toBe(1)
    expect(tool.handler).not.toHaveBeenCalled()
    await broker.respond(id, true, '', 'once')
    expect(await pending).toMatchObject({ status: 'success' })
    expect(
      (await grants.inspect(toolProjectId('project'), tool.id, toolIdentity(tool))).approved,
    ).toBe(false)
  })

  it('does not persist a project grant when its run is stopped during approval', async () => {
    const { runtime, context, grants, controller, broker, operation } = await approvalFixture()
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const pending = runtime.wrap(tool, context)!.handler!({}, invocation())
    const stopped = expect(pending).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(broker.size).toBe(1))
    const approve = grants.approve.bind(grants)
    vi.spyOn(grants, 'approve').mockImplementationOnce(async (...args) => {
      controller.abort()
      broker.release(operation.id)
      return approve(...args)
    })
    await expect(broker.respond(broker.snapshot()[0]!.id, true, '', 'project')).rejects.toThrow(
      'Stopped by the user',
    )
    await stopped
    expect(
      (await grants.inspect(toolProjectId('project'), tool.id, toolIdentity(tool))).approved,
    ).toBe(false)
    expect(tool.handler).not.toHaveBeenCalled()
  })

  it('lets an active ask_once waiter request permission after the original run stops', async () => {
    const { runtime, context, controller } = await toolFixture()
    vi.mocked(context.ask!)
      .mockResolvedValue({ approved: true, answer: '', scope: 'once' })
      .mockImplementationOnce(() => new Promise(() => {}))
    const tool = fixtureTool({ defaultPermission: 'ask_once' })
    const first = runtime.wrap(tool, context)!.handler!({}, invocation())
    const stopped = expect(first).rejects.toThrow('Stopped by the user')
    await vi.waitFor(() => expect(context.ask).toHaveBeenCalledOnce())
    const second = runtime.wrap(tool, { ...context, signal: new AbortController().signal })!
      .handler!({}, invocation())
    controller.abort()
    await stopped
    expect(await second).toMatchObject({ status: 'success' })
    expect(context.ask).toHaveBeenCalledTimes(2)
    expect(tool.handler).toHaveBeenCalledOnce()
  })

  it('rolls back a newly written project grant when its approval disappears during persistence', async () => {
    const { runtime, context, grants, paths, broker, operation } = await approvalFixture()
    const tool = fixtureTool({ defaultPermission: 'ask' })
    const pending = runtime.wrap(tool, context)!.handler!({}, invocation())
    await vi.waitFor(() => expect(broker.size).toBe(1))
    const projectSession = toolProjectId('project')
    const approve = grants.approve.bind(grants)
    vi.spyOn(grants, 'approve').mockImplementationOnce(
      async (session, id, identity, revision, validate) =>
        approve(session, id, identity, revision, () => {
          if (existsSync(paths.toolGrants(projectSession))) broker.release(operation.id)
          validate?.()
        }),
    )
    await expect(broker.respond(broker.snapshot()[0]!.id, true, '', 'project')).rejects.toThrow(
      'Stopped by the user',
    )
    expect(await pending).toMatchObject({ status: 'denied' })
    expect(
      (await new ToolGrantStore(paths).inspect(projectSession, tool.id, toolIdentity(tool)))
        .approved,
    ).toBe(false)
    expect(tool.handler).not.toHaveBeenCalled()
  })
})
