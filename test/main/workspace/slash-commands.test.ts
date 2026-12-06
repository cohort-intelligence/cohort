import { describe, expect, it } from 'vitest'
import { createAgentRequest } from '../../../src/main/agents/configuration/request'
import { MESSAGE_KIND } from '../../../src/shared/conversation-values'
import { fixture, idle } from './controller-fixture'

describe('WorkspaceController slash command backend workflows', () => {
  it('validates explicit skillId on send and injects Skill instructions into the turn prompt', async () => {
    const f = await fixture(false)
    const team = f.controller.team(f.projectId)
    team.plugins = [
      {
        id: 'skill-audit',
        type: 'skill',
        name: 'Security Audit',
        directory: f.root,
        enabled: true,
      },
      {
        id: 'skill-unassigned',
        type: 'skill',
        name: 'Unassigned',
        directory: f.root,
        enabled: true,
      },
    ]
    team.members[0]!.plugins = ['skill-audit']
    await f.controller.command({
      type: 'save-team',
      projectId: f.projectId,
      team,
      acknowledgePluginRisk: true,
    })
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
    })
    const discussion = created.discussions.at(-1)!

    await expect(
      f.controller.command({
        type: 'send',
        discussionId: discussion.id,
        content: 'Run unassigned',
        skillId: 'skill-unassigned',
      }),
    ).rejects.toThrow(/not enabled for this Agent/)

    let capturedPrompt = ''
    f.harness.behavior = async (_context, prompt, _tools, callbacks) => {
      capturedPrompt = prompt
      callbacks.event({ type: 'message', id: 'reply-1', content: 'Audit complete.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Focus on auth handlers',
      skillId: 'skill-audit',
    })
    await idle(f.controller)

    expect(capturedPrompt).toContain('Explicit Skill request')
    expect(capturedPrompt).toContain('skillId: "skill-audit"')
    expect(capturedPrompt).toContain('Focus on auth handlers')
    const saved = f.controller.snapshot().discussions.find((item) => item.id === discussion.id)!
    const userMessage = saved.messages.find((item) => item.role === 'user')
    expect(userMessage?.skillInvocation).toEqual({
      id: 'skill-audit',
      name: 'Security Audit',
    })
  })

  it('compacts discussion history into a checkpoint that slices future replay and invalidates sessionContext', async () => {
    const f = await fixture(false)
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
    })
    const discussion = created.discussions.at(-1)!

    await expect(
      f.controller.command({
        type: 'compact-discussion',
        discussionId: discussion.id,
      }),
    ).rejects.toThrow(/at least one message/)

    const observedSessionContexts: string[] = []
    const observedHistories: string[][] = []
    let compactionContextSawDisabledTools = false

    f.harness.behavior = async (context, prompt, tools, callbacks) => {
      const request = createAgentRequest(context, prompt, tools)
      observedSessionContexts.push(request.sessionContext)
      observedHistories.push(
        context.history.map((item) => `${item.kind ?? 'text'}:${item.content}`),
      )
      if (context.compaction) {
        compactionContextSawDisabledTools =
          request.access.readOnly &&
          request.tooling?.enabled === false &&
          request.access.allowedHostTools.length === 0 &&
          request.plugins.length === 0
        callbacks.event({
          type: 'message',
          id: 'compact-summary',
          content: 'Summary: discussed auth bug and agreed to add token expiry checks.',
        })
        return
      }
      callbacks.event({
        type: 'message',
        id: `reply-${observedHistories.length}`,
        content: `Answer ${observedHistories.length}`,
      })
    }

    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Investigate the auth bug',
    })
    await idle(f.controller)

    await f.controller.command({
      type: 'compact-discussion',
      discussionId: discussion.id,
      focus: 'auth decisions',
    })
    await idle(f.controller)

    expect(compactionContextSawDisabledTools).toBe(true)

    const afterCompact = f.controller
      .snapshot()
      .discussions.find((item) => item.id === discussion.id)!
    const checkpoint = afterCompact.messages.find((item) => item.kind === MESSAGE_KIND.compaction)
    expect(checkpoint).toMatchObject({
      kind: MESSAGE_KIND.compaction,
      status: 'complete',
      content: 'Summary: discussed auth bug and agreed to add token expiry checks.',
    })
    // Original messages remain visible in UI history.
    expect(afterCompact.messages.some((item) => item.content === 'Investigate the auth bug')).toBe(
      true,
    )

    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Now implement the expiry check',
    })
    await idle(f.controller)

    // Turn 3 replays starting from the compaction checkpoint rather than turn 1's raw messages.
    expect(observedHistories[2]).toEqual([
      'compaction:Summary: discussed auth bug and agreed to add token expiry checks.',
    ])
    // Session context changes after compaction so cached Copilot SDK sessions refresh cleanly.
    expect(observedSessionContexts[2]).not.toBe(observedSessionContexts[0])
  })

  it('preserves uncompacted history when compaction fails', async () => {
    const f = await fixture(false)
    const created = await f.controller.command({
      type: 'create-discussion',
      projectId: f.projectId,
    })
    const discussion = created.discussions.at(-1)!

    let step = 0
    let thirdTurnHistory: string[] = []
    f.harness.behavior = async (context, _prompt, _tools, callbacks) => {
      step++
      if (step === 1) {
        callbacks.event({ type: 'message', id: 'm1', content: 'Original analysis.' })
        return
      }
      if (step === 2) {
        callbacks.event({ type: 'delta', id: 'c1', content: 'Partial summary...' })
        throw new Error('Provider rate limit')
      }
      thirdTurnHistory = context.history.map((item) => `${item.kind ?? 'text'}:${item.content}`)
      callbacks.event({ type: 'message', id: 'm3', content: 'Continued safely.' })
    }

    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'First question',
    })
    await idle(f.controller)

    await f.controller.command({
      type: 'compact-discussion',
      discussionId: discussion.id,
    })
    await idle(f.controller)

    await f.controller.command({
      type: 'send',
      discussionId: discussion.id,
      content: 'Follow-up after failed compaction',
    })
    await idle(f.controller)

    expect(thirdTurnHistory).toEqual(['text:First question', 'text:Original analysis.'])
  })
})
