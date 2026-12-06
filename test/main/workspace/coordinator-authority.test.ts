import { describe, expect, it, vi } from 'vitest'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { invoke, deferred, fixture, idle, sourceStatus, approval } from './controller-fixture'

describe('Coordinator orchestration and authority', () => {
  it('validates model/effort support when saving settings and preserves advertised connection capabilities', async () => {
    const f = await fixture()
    f.harness.models = [
      {
        id: 'test-model',
        name: 'Test',
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['low', 'max'],
        defaultReasoningEffort: 'low',
      },
    ]
    await f.controller.connect()
    const team = f.controller.team(f.projectId)
    team.members[1]!.reasoningEffort = 'max'
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team }),
    ).rejects.toThrow(/known effective model/)
    team.members[1]!.model = 'test-model'
    team.members[1]!.reasoningEffort = 'high'
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team }),
    ).rejects.toThrow(/does not support/)
    team.members[1]!.reasoningEffort = 'max'
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Reason with the configured effort.',
    })
    await idle(f.controller)
    expect(f.harness.calls[0]!.context.member.reasoningEffort).toBe('max')
    expect(f.controller.snapshot().connection.models[0]).toMatchObject({
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['low', 'max'],
      defaultReasoningEffort: 'low',
    })
  })

  it('retains the original Coordinator identity across human save/import-equivalent updates', async () => {
    const f = await fixture()
    const replacement = f.controller.team(f.projectId)
    replacement.members[0]!.id = 'replacement-coordinator'
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team: replacement }),
    ).rejects.toThrow(/original Coordinator identity/)
    const demotion = f.controller.team(f.projectId)
    demotion.members[0]!.role = 'specialist'
    demotion.members[1]!.role = 'coordinator'
    await expect(
      f.controller.command({ type: 'save-team', projectId: f.projectId, team: demotion }),
    ).rejects.toThrow(/original Coordinator identity/)
    const valid = f.controller.team(f.projectId)
    valid.members[0]!.prompt = 'Updated human-defined Coordinator instructions.'
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team: valid })
    expect(
      (await new SettingsStore(f.directory).repository(f.projectId)).team.members[0],
    ).toMatchObject({
      id: 'coordinator',
      role: 'coordinator',
      prompt: valid.members[0]!.prompt,
    })
  })

  it('persists explicit dual input attribution and isolates each member’s discussion and delegation sessions', async () => {
    const f = await fixture()
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === 'coordinator') {
        const result = await invoke(tools, 'call_agent', {
          memberId: 'implementer',
          instruction: 'Investigate the interface, do not edit.',
          readOnly: true,
        })
        expect(result).toMatchObject({
          memberId: 'implementer',
          conclusion: 'implementer conclusion',
        })
      }
      callbacks.event({
        type: 'message',
        id: 'same-native-id',
        content: `${context.member.id} conclusion`,
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Coordinate focused research.',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Human specialist question',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'reviewer',
      content: 'Another member question',
    })
    await idle(f.controller)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Follow up',
    })
    await idle(f.controller)
    const delegated = f.harness.calls.find((call) => call.context.purpose === 'delegation')!
    const human = f.harness.calls.filter(
      (call) => call.context.member.id === 'implementer' && call.context.purpose === 'discussion',
    )
    expect(delegated.context).toMatchObject({
      readOnly: true,
      inputSource: 'coordinator',
      senderId: 'coordinator',
    })
    expect(delegated.context.key).not.toBe(human[0]!.context.key)
    expect(human[1]!.context.key).toBe(human[0]!.context.key)
    expect(human[0]!.context.history).toEqual([])
    expect(human[1]!.context.history.map((item) => item.content)).toEqual([
      'Human specialist question',
      'implementer conclusion',
    ])
    expect(
      f.harness.calls.find((call) => call.context.member.id === 'reviewer')!.context.history,
    ).toEqual([])
    const messages = (await new WorkspaceStore(f.directory).load()).discussions[0]!.messages
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: 'user',
        memberId: 'coordinator',
        inputSource: 'coordinator',
        recipientId: 'implementer',
      }),
    )
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: 'user',
        memberId: null,
        inputSource: 'user',
        recipientId: 'implementer',
        content: 'Human specialist question',
      }),
    )
    expect(
      messages
        .filter((item) => item.role === 'assistant')
        .every((item) => item.recipientId === item.memberId),
    ).toBe(true)
    expect(new Set(messages.map((item) => item.id)).size).toBe(messages.length)
    expect(await sourceStatus(f.root)).toBe('')
  }, 90_000)

  it('reserves a member before initialization, rejects other topics/owners, and permits different available Agents', async () => {
    const f = await fixture()
    const other = (
      await f.controller.command({
        type: 'create-discussion',
        projectId: f.projectId,
        title: 'Independent topic',
      })
    ).discussions.at(-1)!
    const connected = deferred()
    const entered = deferred()
    const originalConnect = f.harness.connect.bind(f.harness)
    vi.spyOn(f.harness, 'connect').mockImplementation(async () => {
      entered.resolve()
      await connected.promise
      return originalConnect()
    })
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      await callbacks.ask({ title: 'Pending member decision', detail: '' })
    }
    try {
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        memberId: 'implementer',
        content: 'First owner',
      })
      await entered.promise
      expect(f.controller.snapshot().agentRuns).toMatchObject([
        { memberId: 'implementer', owner: 'user', phase: 'discussion' },
      ])
      await expect(
        f.controller.command({
          type: 'send',
          discussionId: other.id,
          memberId: 'implementer',
          content: 'Illegal second owner',
        }),
      ).rejects.toThrow(/busy/)
      await f.controller.command({
        type: 'send',
        discussionId: other.id,
        memberId: 'reviewer',
        content: 'Independent owner',
      })
      expect(
        f.controller
          .snapshot()
          .agentRuns!.map((run) => run.memberId)
          .sort(),
      ).toEqual(['implementer', 'reviewer'])
      await f.controller.command({
        type: 'stop-discussion',
        discussionId: other.id,
        memberId: 'implementer',
      })
      await expect(
        f.controller.command({
          type: 'send',
          discussionId: other.id,
          memberId: 'implementer',
          content: 'Too early after stop',
        }),
      ).rejects.toThrow(/busy/)
    } finally {
      connected.resolve()
    }
    await approval(f.controller)
    await f.controller.command({
      type: 'stop-discussion',
      discussionId: other.id,
      memberId: 'reviewer',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().agentRuns).toEqual([])
    expect(f.controller.snapshot().approvals).toEqual([])
    expect(f.harness.calls.map((call) => call.context.member.id)).toEqual(['reviewer'])
  })

  it('keeps a cancelled member leased until its owned SDK abort request actually settles', async () => {
    const f = await fixture()
    const abortGate = deferred()
    f.harness.abortBehavior = () => abortGate.promise
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      await callbacks.ask({ title: 'Pending run', detail: '' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Start',
    })
    await approval(f.controller)
    try {
      await f.controller.command({
        type: 'stop-discussion',
        discussionId: f.discussionId,
        memberId: 'implementer',
      })
      await vi.waitFor(() => expect(f.harness.aborts).toHaveLength(1))
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(f.controller.snapshot().agentRuns).toMatchObject([{ memberId: 'implementer' }])
      await expect(
        f.controller.command({
          type: 'send',
          discussionId: f.discussionId,
          memberId: 'implementer',
          content: 'Too early',
        }),
      ).rejects.toThrow(/busy/)
    } finally {
      abortGate.resolve()
    }
    await idle(f.controller)
    expect(f.controller.snapshot().agentRuns).toEqual([])
  })

  it('keeps discussion status running while another available member continues in the same topic', async () => {
    const f = await fixture()
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      await callbacks.ask({ title: 'Member-specific question', detail: '' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'First',
    })
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'reviewer',
      content: 'Second',
    })
    await approval(f.controller)
    expect(f.controller.snapshot().agentRuns).toHaveLength(2)
    expect(f.harness.calls).toHaveLength(1)
    await f.controller.command({
      type: 'stop-discussion',
      discussionId: f.discussionId,
      memberId: 'implementer',
    })
    await vi.waitFor(
      () =>
        expect(
          f.controller.snapshot().agentRuns?.some((run) => run.memberId === 'implementer'),
        ).toBe(false),
      { timeout: 20_000 },
    )
    await approval(f.controller)
    expect(f.controller.snapshot().discussions[0]!.status).toBe('running')
    expect(f.controller.snapshot().approvals).toMatchObject([{ memberId: 'reviewer' }])
    await f.controller.command({
      type: 'stop-discussion',
      discussionId: f.discussionId,
      memberId: 'reviewer',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.status).toBe('idle')
  })

  it.each(['awaited', 'detached'] as const)(
    'cancels and drains %s Coordinator member calls and approval leases',
    async (kind) => {
      const f = await fixture()
      let childSettled = false
      f.harness.behavior = async (context, _prompt, tools, callbacks) => {
        if (context.member.id === 'coordinator') {
          const child = invoke(tools, 'call_agent', {
            memberId: 'implementer',
            instruction: 'Focused read-only advice',
            readOnly: true,
          }).finally(() => {
            childSettled = true
          })
          if (kind === 'awaited') await child
          else {
            void child.catch(() => {})
            await approval(f.controller)
          }
        } else {
          await callbacks.ask({ title: 'Nested member permission', detail: '' })
        }
      }
      await f.controller.command({
        type: 'send',
        discussionId: f.discussionId,
        content: 'Call a member.',
      })
      if (kind === 'awaited') {
        await approval(f.controller)
        expect(f.controller.snapshot().agentRuns).toMatchObject([
          { memberId: 'coordinator', owner: 'user' },
          { memberId: 'implementer', owner: 'coordinator', phase: 'delegation' },
        ])
        await f.controller.command({
          type: 'stop-discussion',
          discussionId: f.discussionId,
          memberId: 'implementer',
        })
      }
      await idle(f.controller)
      expect(childSettled).toBe(true)
      expect(f.controller.snapshot().agentRuns).toEqual([])
      expect(f.controller.snapshot().approvals).toEqual([])
      expect(f.harness.aborts).toContain(
        f.harness.calls.find((call) => call.context.member.id === 'implementer')!.context.key,
      )
    },
  )
})
