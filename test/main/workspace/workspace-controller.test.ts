import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testGit } from '../../support/project'
import { defaultTeam } from '../../../src/shared/team'
import { WorkspaceStore } from '../../../src/main/workspace/store'
import { invoke, deferred, configuredTeam, fixture, idle, saveTemplate } from './controller-fixture'

describe('autonomous discussion-driven teams', () => {
  it('answers a simple request with only the Coordinator and no workflow objects', async () => {
    const f = await fixture(false)
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Explain the purpose; do not edit.',
    })
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(f.harness.calls).toHaveLength(1)
    expect(state.projects[0]!.team.members).toHaveLength(1)
    expect(state.executions).toMatchObject([
      { memberId: 'coordinator', phase: 'discussion', status: 'complete', parentRunId: null },
    ])
    expect(state.executions[0]!.inputMessageId).toBe(state.discussions[0]!.messages[0]!.id)
    expect(state.discussions[0]!.messages[0]!.runId).toBe(state.executions[0]!.id)
    expect(state.approvals).toEqual([])
    expect(state.checks).toEqual([])
    expect(state).not.toHaveProperty('tasks')
    expect(await readFile(join(f.root, 'feature.ts'), 'utf8')).toContain('"open"')
  })

  it('reports an empty Coordinator outcome explicitly instead of fabricating completion', async () => {
    const f = await fixture(false)
    f.harness.behavior = async () => {}
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Investigate.',
    })
    await idle(f.controller)
    const discussion = f.controller.snapshot().discussions[0]!
    expect(discussion.error).toContain('returned no final answer')
    expect(discussion.messages.at(-1)).toMatchObject({
      role: 'assistant',
      status: 'error',
      content: expect.stringContaining('returned no final answer'),
    })
    expect(f.controller.snapshot().checks).toEqual([])
  })

  it('lets a writable member consult one read-only peer without recursive calls', async () => {
    const f = await fixture()
    const question = 'What does the diff show?'
    f.harness.behavior = async (context, prompt, tools, callbacks) => {
      if (context.member.id === 'implementer') {
        for (const memberId of ['implementer', 'coordinator', 'unknown'])
          await expect(invoke(tools, 'ask_peer', { memberId, question })).rejects.toThrow(
            /teammate/,
          )
        const ask = () => invoke(tools, 'ask_peer', { memberId: 'reviewer', question })
        expect(await ask()).toEqual({
          status: 'answered',
          memberId: 'reviewer',
          guidance: 'No changes.',
        })
        await expect(ask()).rejects.toThrow(/Only one/)
      } else {
        expect(prompt).toContain(question)
        expect(context).toMatchObject({ readOnly: true, coordination: true, history: [] })
        expect(tools.map((tool) => tool.name)).toEqual(['project_diff'])
        await invoke(tools, 'project_diff', {})
      }
      callbacks.event({ type: 'message', id: 'answer', content: 'No changes.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Check the diff.',
    })
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(state.executions).toMatchObject([
      { memberId: 'implementer', status: 'complete' },
      {
        memberId: 'reviewer',
        parentRunId: state.executions[0]!.id,
        status: 'complete',
        readOnly: true,
      },
    ])
    expect(state.agentRuns).toEqual([])
  })

  it('returns busy without waiting for, interrupting or queuing another delegated run', async () => {
    const f = await fixture()
    const entered = deferred()
    const release = deferred()
    let result: unknown
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === 'coordinator') {
        const delegate = (memberId: string) =>
          invoke(tools, 'call_agent', { memberId, instruction: 'Inspect.', readOnly: true })
        const active = delegate('reviewer')
        await entered.promise
        try {
          await delegate('implementer')
        } finally {
          release.resolve()
          await active
        }
      } else if (context.member.id === 'reviewer') {
        entered.resolve()
        await release.promise
      } else {
        expect(tools.find((tool) => tool.name === 'ask_peer')?.description).toContain(
          '"id":"reviewer","name":"Fixture reviewer","busy":true',
        )
        result = await invoke(tools, 'ask_peer', {
          memberId: 'reviewer',
          question: 'Any findings?',
        })
      }
      callbacks.event({ type: 'message', id: 'answer', content: 'Done.' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Inspect in parallel.',
    })
    await idle(f.controller)
    expect(result).toEqual({ status: 'busy', memberId: 'reviewer' })
    expect(f.harness.calls).toHaveLength(3)
    expect(f.harness.aborts).toEqual([])
    expect(f.controller.snapshot().executions.map((run) => run.status)).toEqual([
      'complete',
      'complete',
      'complete',
    ])
  })

  it('lets a writable standalone member obtain read-only Coordinator inspection without deadlocking', async () => {
    const f = await fixture()
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === 'implementer') {
        const result = await invoke(tools, 'escalate_to_coordinator', {
          problem: 'Clarify the current source state.',
          attempted: ['Read the requested scope.'],
          currentState: 'No edits are needed.',
        })
        expect(result).toMatchObject({
          guidance: expect.stringContaining('Inspected the selected source.'),
        })
      } else {
        expect(context).toMatchObject({ purpose: 'recovery', readOnly: true, coordination: true })
        await invoke(tools, 'project_diff', {})
      }
      callbacks.event({
        type: 'message',
        id: 'result',
        content:
          context.member.id === 'coordinator'
            ? 'Inspected the selected source.'
            : 'Resolved the focused question.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      memberId: 'implementer',
      content: 'Investigate and ask for guidance if needed.',
    })
    await idle(f.controller)
    expect(f.harness.calls.map((call) => call.context.member.id)).toEqual([
      'implementer',
      'coordinator',
    ])
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
    expect(f.controller.snapshot().executions).toMatchObject([
      { memberId: 'implementer', readOnly: false, status: 'complete' },
      {
        memberId: 'coordinator',
        phase: 'recovery',
        parentRunId: f.controller.snapshot().executions[0]!.id,
        readOnly: true,
        status: 'complete',
      },
    ])
    expect(f.controller.snapshot().approvals).toEqual([])
  })

  it('adds members, discusses ownership, executes and reviews actual source changes, then returns a grounded final result', async () => {
    const f = await fixture(false)
    const memberIds = new Map<string, string>()
    const templates = new Map<string, { templateId: string; revision: number }>()
    for (const member of configuredTeam().members.slice(1))
      templates.set(member.id, await saveTemplate(f.controller, member.name, member.prompt))
    await writeFile(join(f.root, 'existing.txt'), 'Keep the user changes intact')
    await writeFile(
      join(f.root, 'verify.cjs'),
      'const fs = require("node:fs"); const assert = require("node:assert/strict"); assert.match(fs.readFileSync("feature.ts", "utf8"), /"done"/); console.log("actual-team-check");',
    )
    await writeFile(
      join(f.root, 'package.json'),
      JSON.stringify({ scripts: { test: 'node verify.cjs' } }),
    )
    const head = await testGit(f.root, 'rev-parse', 'HEAD')
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    f.harness.behavior = async (context, prompt, tools, callbacks) => {
      expect(context.directory).toBe(f.root)
      const answer = (content: string) =>
        callbacks.event({ type: 'message', id: 'result', content })
      if (context.member.id === context.project.team.coordinatorId) {
        expect(tools.map((tool) => tool.name)).not.toContain('propose_task')
        for (const member of configuredTeam().members.slice(1)) {
          await invoke(tools, 'add_agent_from_library', {
            agent: templates.get(member.id),
            reason: 'A focused implementer and independent reviewer will help.',
          })
          memberIds.set(member.id, f.controller.team(f.projectId).members.at(-1)!.id)
        }
        expect(f.controller.snapshot().approvals).toEqual([])
        callbacks.event({
          type: 'message',
          id: 'progress',
          content: 'The team is discussing the implementation and verification.',
        })
        const meeting = await invoke(tools, 'team_meeting', {
          memberIds: [memberIds.get('implementer')!, memberIds.get('reviewer')!],
          agenda: 'Agree on ownership and observable verification.',
        })
        expect(meeting).toMatchObject({
          rounds: 1,
          conclusions: [
            { memberId: memberIds.get('implementer') },
            { memberId: memberIds.get('reviewer') },
          ],
        })
        expect(
          await invoke(tools, 'call_agent', {
            memberId: memberIds.get('implementer'),
            instruction: 'Set status to done and run the test.',
          }),
        ).toMatchObject({ conclusion: 'Updated feature.ts; actual-team-check passed.' })
        expect(
          await invoke(tools, 'call_agent', {
            memberId: memberIds.get('reviewer'),
            instruction: 'Inspect the actual diff and recorded test.',
            readOnly: true,
          }),
        ).toMatchObject({ conclusion: 'The actual diff and test support the requested change.' })
        answer(
          'Completed: status is done. The actual test passed; existing user changes were preserved.',
        )
      } else if (context.purpose === 'meeting') {
        expect(context.readOnly).toBe(true)
        expect(tools.map((tool) => tool.name)).not.toContain('run_project_check')
        if (context.member.id === memberIds.get('implementer'))
          answer('I will update only feature.ts and run the existing test.')
        else {
          expect(prompt).toContain('I will update only feature.ts')
          expect(prompt).toContain('The team is discussing')
          answer('I will independently inspect the actual diff and check evidence.')
        }
      } else if (context.member.id === memberIds.get('implementer')) {
        expect(context.readOnly).toBe(false)
        await writeFile(join(context.directory, 'feature.ts'), 'export const status = "done"\n')
        expect(await invoke(tools, 'run_project_check', { name: 'test' })).toMatchObject({
          status: 'passed',
          exitCode: 0,
          output: expect.stringContaining('actual-team-check'),
        })
        answer('Updated feature.ts; actual-team-check passed.')
      } else {
        expect(context.readOnly).toBe(true)
        expect(await invoke(tools, 'project_diff', { path: 'feature.ts' })).toMatchObject({
          diff: expect.stringContaining('+export const status = "done"'),
        })
        answer('The actual diff and test support the requested change.')
      }
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Implement the status change with focused team collaboration.',
    })
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(state.discussions[0]!.error).toBeNull()
    expect(state.discussions[0]!.messages.at(-1)!.content).toContain('Completed: status is done')
    expect(state.executions).toHaveLength(5)
    expect(state.executions.every((run) => run.status === 'complete')).toBe(true)
    const root = state.executions.find((run) => run.parentRunId === null)!
    expect(state.executions.filter((run) => run.parentRunId === root.id)).toHaveLength(4)
    expect(state.checks).toHaveLength(1)
    expect(state.checks[0]).toMatchObject({
      projectId: f.projectId,
      discussionId: f.discussionId,
      memberId: memberIds.get('implementer'),
      workspace: { path: f.root },
      status: 'passed',
    })
    expect(state.checks[0]!.codeState.id).toBe(state.projects[0]!.codeState!.id)
    expect(state.approvals).toEqual([])
    expect(state.toolPolicies?.find((policy) => policy.discussionId === f.discussionId)?.mode).toBe(
      'allow_all',
    )
    expect(await readFile(join(f.root, 'existing.txt'), 'utf8')).toBe(
      'Keep the user changes intact',
    )
    expect(await testGit(f.root, 'rev-parse', 'HEAD')).toBe(head)
    const persisted = await new WorkspaceStore(f.directory).load()
    expect(persisted.executions).toHaveLength(5)
    expect(persisted.checks[0]!.status).toBe('passed')
  }, 90_000)

  it('queues user corrections during an active response without duplicate Coordinator invocations', async () => {
    const f = await fixture(false)
    const entered = deferred()
    const release = deferred()
    f.harness.abortBehavior = async () => release.resolve()
    f.harness.behavior = async (_context, prompt, _tools, callbacks) => {
      if (f.harness.calls.length === 1) {
        expect(prompt).not.toContain('Also handle empty input')
        entered.resolve()
        await release.promise
        callbacks.event({
          type: 'message',
          id: 'result',
          content: 'Initial investigation completed.',
        })
      } else {
        expect(prompt).toContain('Also handle empty input')
        expect(f.harness.calls.at(-1)!.context.history.map((item) => item.content)).toContain(
          'Initial investigation completed.',
        )
        callbacks.event({
          type: 'message',
          id: 'result',
          content: 'The correction has also been handled.',
        })
      }
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Investigate the status code.',
    })
    await entered.promise
    const submissionId = randomUUID()
    const correction = {
      type: 'send',
      discussionId: f.discussionId,
      content: 'Also handle empty input',
      submissionId,
    } as const
    await f.controller.command(correction)
    await expect(f.controller.command(correction)).rejects.toThrow('already been accepted')
    expect(f.harness.calls).toHaveLength(1)
    expect(f.controller.snapshot().agentRuns).toHaveLength(1)
    expect(f.controller.snapshot().discussions[0]!.messages.at(-1)).toMatchObject({
      id: expect.stringMatching(`^context:[0-9a-f]{32}:input:${submissionId}$`),
      content: 'Also handle empty input',
      queued: true,
    })
    release.resolve()
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(f.harness.calls).toHaveLength(2)
    expect(state.executions.map((run) => run.status)).toEqual(['complete', 'complete'])
    expect(state.discussions[0]!.messages.filter((message) => message.queued)).toEqual([])
    expect(state.discussions[0]!.messages.at(-1)!.content).toContain(
      'correction has also been handled',
    )
  })

  it('stops active work and interrupts queued input instead of silently resuming it', async () => {
    const f = await fixture(false)
    const entered = deferred()
    const released = deferred()
    f.harness.abortBehavior = async () => released.resolve()
    f.harness.behavior = async (_context, _prompt, _tools, callbacks) => {
      callbacks.event({ type: 'delta', id: 'result', content: 'Investigating' })
      entered.resolve()
      await released.promise
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Investigate',
    })
    await entered.promise
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Queued correction',
    })
    await f.controller.command({ type: 'stop-discussion', discussionId: f.discussionId })
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(f.harness.calls).toHaveLength(1)
    expect(state.executions[0]!.status).toBe('interrupted')
    expect(
      state.discussions[0]!.messages.find((message) => message.content === 'Queued correction'),
    ).toMatchObject({ queued: false, status: 'interrupted' })
    expect(state.agentRuns).toEqual([])
  })

  it('retains explicit tool permission prompts without reintroducing workflow approval', async () => {
    const f = await fixture(false)
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      const record = await invoke(tools, 'run_project_check', { name: 'test' })
      expect(record).toMatchObject({ status: 'passed' })
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'The actual requested check passed.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Run the existing test.',
    })
    await vi.waitFor(() => expect(f.controller.snapshot().approvals).toHaveLength(1), {
      timeout: 100_000,
    })
    const approval = f.controller.snapshot().approvals[0]!
    expect(approval).toMatchObject({
      kind: 'permission',
      title: 'Run project check: test',
      runId: f.controller.snapshot().executions[0]!.id,
    })
    await f.controller.command({
      type: 'respond',
      approvalId: approval.id,
      approved: true,
      answer: '',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().checks[0]!.status).toBe('passed')
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('cannot bypass Deny in Allow all mode and reports failures as failures', async () => {
    const f = await fixture(false)
    const team = defaultTeam()
    team.tools = { builtins: [], permissions: { 'app/run_project_check': 'deny' } }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team })
    await f.controller.command({
      type: 'set-tool-mode',
      discussionId: f.discussionId,
      mode: 'allow_all',
    })
    f.harness.behavior = async (_context, _prompt, tools) => {
      await invoke(tools, 'run_project_check', { name: 'test' })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Run the test.',
    })
    await idle(f.controller)
    const state = f.controller.snapshot()
    expect(state.executions[0]!.status).toBe('failed')
    expect(state.checks).toEqual([])
    expect(state.approvals).toEqual([])
    expect(state.discussions[0]!.error).toMatch(/denied/i)
  })

  it('rejects team policy changes and capability expansion during autonomous setup', async () => {
    const f = await fixture(false)
    const original = defaultTeam()
    original.members[0]!.tools = { builtins: ['filesystem'], disabled: ['app/run_project_check'] }
    await f.controller.command({ type: 'save-team', projectId: f.projectId, team: original })
    f.harness.behavior = async (_context, _prompt, tools, callbacks) => {
      await expect(
        invoke(tools, 'create_agent', {
          reason: 'Change defaults',
          agent: { name: 'Helper', prompt: 'Help', defaults: { model: 'test-model' } },
        }),
      ).rejects.toThrow(/Unrecognized key/)
      const agent = {
        name: 'Helper',
        prompt: 'Help',
        tools: { builtins: ['filesystem', 'shell'] },
      }
      await expect(invoke(tools, 'create_agent', { reason: 'Add helper', agent })).rejects.toThrow(
        'cannot broaden',
      )
      expect(f.controller.snapshot().projects[0]!.team).toEqual(original)
      expect(f.controller.snapshot().approvals).toEqual([])
      callbacks.event({
        type: 'message',
        id: 'result',
        content: 'Existing permissions were preserved.',
      })
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Consider adding a helper.',
    })
    await idle(f.controller)
    expect(f.controller.snapshot().discussions[0]!.error).toBeNull()
  })

  it('serializes writable delegations but allows the Coordinator to continue after both results', async () => {
    const f = await fixture()
    const events: string[] = []
    let active = 0
    let peak = 0
    f.harness.behavior = async (context, _prompt, tools, callbacks) => {
      if (context.member.id === context.project.team.coordinatorId) {
        await Promise.all(
          ['implementer', 'reviewer'].map((memberId) =>
            invoke(tools, 'call_agent', {
              memberId,
              instruction: 'Write your own file.',
              readOnly: false,
            }),
          ),
        )
        callbacks.event({ type: 'message', id: 'result', content: 'Both assignments completed.' })
      } else {
        active++
        peak = Math.max(peak, active)
        events.push(`start:${context.member.id}`)
        await new Promise((resolve) => setTimeout(resolve, 20))
        await callbacks.withWorkspace!(async () => {
          await writeFile(
            join(context.directory, `${context.member.id}.txt`),
            'Actual member output',
          )
        })
        active--
        events.push(`end:${context.member.id}`)
        callbacks.event({
          type: 'message',
          id: 'result',
          content: `Wrote ${context.member.id}.txt`,
        })
      }
    }
    await f.controller.command({
      type: 'send',
      discussionId: f.discussionId,
      content: 'Split the two independent file changes.',
    })
    await idle(f.controller)
    expect(peak).toBe(1)
    expect(events).toHaveLength(4)
    expect(events[1]!.startsWith('end:')).toBe(true)
    expect(f.controller.snapshot().discussions[0]!.messages.at(-1)!.content).toBe(
      'Both assignments completed.',
    )
  })
})
