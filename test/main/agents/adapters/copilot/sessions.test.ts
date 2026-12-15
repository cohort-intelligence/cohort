import { describe, expect, it, vi } from 'vitest'
import { callbacks, sdk, setup, tools } from './test-support'

describe('Copilot adapter sessions', () => {
  it('attributes Coordinator inputs and recipients in both replay history and native turns', async () => {
    const { harness, context } = await setup()
    context.member = { ...context.member, id: 'specialist', role: 'specialist' }
    context.inputSource = 'coordinator'
    context.senderId = 'coordinator'
    context.history = [
      {
        id: 'old',
        role: 'user',
        memberId: null,
        recipientId: 'specialist',
        inputSource: 'user',
        content: 'Human evidence',
        status: 'complete',
        createdAt: 1,
      },
      {
        id: 'reply',
        role: 'assistant',
        memberId: 'specialist',
        recipientId: 'specialist',
        content: 'Earlier conclusion',
        status: 'complete',
        createdAt: 2,
      },
      {
        id: 'thought',
        role: 'assistant',
        kind: 'reasoning',
        memberId: 'specialist',
        content: 'Display-only reasoning',
        status: 'complete',
        createdAt: 3,
      },
    ]
    await harness.run(context, 'Focused question', [], callbacks())
    expect(sdk.prompts[0]).toContain('source: user, sender: user, recipient: specialist')
    expect(sdk.prompts[0]).toContain('Coordinator (coordinator) -> Agent specialist')
    expect(sdk.prompts[0]).not.toContain('Display-only reasoning')
    await harness.stop()
  })

  it('discards a failed-stop session instead of granting its late permissions to a later invocation', async () => {
    const { harness, context } = await setup()
    sdk.send = async () => {
      throw new Error('Native failure')
    }
    sdk.abort.mockRejectedValueOnce(new Error('Abort unavailable'))
    await expect(harness.run(context, 'failed run', tools('one'), callbacks())).rejects.toThrow(
      /Stop failed: Abort unavailable/,
    )
    expect(sdk.disconnect).toHaveBeenCalledOnce()
    const old = sdk.configs[0]!
    sdk.send = async () => {
      expect(
        await old.onPermissionRequest!(
          {
            kind: 'custom-tool',
            toolName: 'custom:project_diff',
            toolDescription: 'Late request',
            managedApprovalRequired: true,
          },
          { sessionId: 'old-session' },
        ),
      ).toMatchObject({ kind: 'reject' })
    }
    const current = callbacks()
    await harness.run(context, 'fresh run', tools('two'), current)
    expect(sdk.configs).toHaveLength(2)
    expect(current.ask).not.toHaveBeenCalled()
    await harness.stop()
  })

  it('reuses a session but dispatches tools, permissions and questions to the current turn', async () => {
    const { harness, context } = await setup()
    const first = callbacks()
    const second = callbacks()
    const responses: unknown[] = []
    sdk.send = async () => {
      const config = sdk.configs[0]!
      responses.push(
        await config.tools![0]!.handler!(
          {},
          { sessionId: 'session', toolCallId: 'call', toolName: 'project_diff', arguments: {} },
        ),
      )
      await config.onPermissionRequest!(
        {
          kind: 'custom-tool',
          toolName: 'custom:project_diff',
          toolDescription: 'Get diff',
          managedApprovalRequired: true,
        },
        { sessionId: 'session' },
      )
      await config.onUserInputRequest!(
        { question: 'Continue?', choices: ['yes'], allowFreeform: false },
        { sessionId: 'session' },
      )
    }
    await harness.run(context, 'first', tools('first tool'), first)
    await harness.run(context, 'second', tools('second tool'), second)
    expect(sdk.configs).toHaveLength(1)
    expect(responses).toEqual(['first tool', 'second tool'])
    expect(first.ask).toHaveBeenCalledTimes(2)
    expect(second.ask).toHaveBeenCalledTimes(2)
    expect(
      await sdk.configs[0]!.onPermissionRequest!(
        { kind: 'read', path: '.', intention: 'late' },
        { sessionId: 'session' },
      ),
    ).toMatchObject({ kind: 'reject' })
    await harness.stop()
    expect(sdk.stop).toHaveBeenCalledOnce()
  })

  it('reuses sessions across same-directory Git changes and recreates for changed directory, tool schema or Team configuration', async () => {
    const { harness, context } = await setup(false)
    context.workspace = {
      id: 'first',
      path: context.directory,
      repositoryPath: null,
      branch: 'main',
      head: 'aaaa',
    }
    await harness.run(context, 'first', tools('first'), callbacks())
    context.workspace = { ...context.workspace, id: 'second', branch: 'feature', head: 'bbbb' }
    await harness.run(context, 'same-directory', tools('same-directory'), callbacks())
    expect(sdk.configs).toHaveLength(1)
    expect(sdk.disconnect).not.toHaveBeenCalled()

    context.directory = `${context.directory}-worktree`
    context.workspace = { ...context.workspace, id: 'third', path: context.directory }
    await harness.run(context, 'second', tools('second'), callbacks())
    context.member = { ...context.member, prompt: 'Changed instructions' }
    await harness.run(context, 'third', tools('third'), callbacks())
    await harness.run(
      context,
      'fourth',
      [
        {
          ...tools('fourth')[0]!,
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      ],
      callbacks(),
    )
    expect(sdk.configs).toHaveLength(4)
    expect(sdk.disconnect).toHaveBeenCalledTimes(3)
    await harness.stop()
  })

  it('does not grant a late first-turn approval to a reused second turn', async () => {
    const { harness, context } = await setup()
    const first = callbacks()
    let approve!: (answer: { approved: boolean; answer: string }) => void
    vi.mocked(first.ask).mockImplementation(
      () =>
        new Promise((resolve) => {
          approve = resolve
        }),
    )
    let late: Promise<unknown> | undefined
    sdk.send = async () => {
      late = Promise.resolve(
        sdk.configs[0]!.onPermissionRequest!(
          {
            kind: 'custom-tool',
            toolName: 'custom:project_diff',
            toolDescription: 'diff',
            managedApprovalRequired: true,
          },
          { sessionId: 'session' },
        ),
      )
    }
    await harness.run(context, 'first', tools('first'), first)
    sdk.send = async () => {
      approve({ approved: true, answer: 'yes' })
      expect(await late).toMatchObject({ kind: 'reject' })
    }
    await harness.run(context, 'second', tools('second'), callbacks())
    await harness.stop()
  })

  it('recreates sessions and enforces read-only guidance when entering coordinator recovery', async () => {
    const { harness, context } = await setup()
    await harness.run(context, 'work', tools('diff'), callbacks())
    context.coordination = true
    await harness.run(context, 'recovery', tools('diff'), callbacks())
    expect(sdk.configs).toHaveLength(2)
    const config = sdk.configs[1]!
    expect(config.systemMessage).toMatchObject({
      content: expect.stringContaining('CURRENT MODE: read-only team discussion'),
    })
    expect(config.availableTools).not.toContain('builtin:bash')
    expect(config.mcpServers).toEqual({})
    await harness.stop()
  })
})
