import { describe, expect, it } from 'vitest'
import { activitySchema, type Activity, type Message } from '../../../src/shared/contracts'
import { conversationTimeline } from '../../../src/shared/conversation-timeline'
import { BUILTIN_TOOL, HOST_TOOL } from '../../../src/shared/host-tool-names'
import {
  activitySections,
  activitySummary,
  conversationSections,
  toolReadSummary,
} from '../../../src/renderer/conversation/activity-groups'
import { describeToolCall } from '../../../src/renderer/conversation/tool-activity'

function activity(id: string, overrides: Partial<Activity> = {}): Activity {
  return {
    id,
    projectId: 'project',
    discussionId: 'discussion',
    runId: null,
    memberId: 'agent',
    label: 'Read file',
    detail: 'feature.ts',
    createdAt: 1_000,
    completedAt: 3_000,
    status: 'complete',
    ...overrides,
  }
}

describe('compact conversation activity', () => {
  it('folds only finished work before text from the same run and leaves exceptions outside', () => {
    const answer: Message = {
      id: 'answer',
      role: 'assistant',
      memberId: 'agent',
      runId: 'run',
      content: 'Result',
      status: 'streaming',
      createdAt: 4000,
    }
    const tool = activity('first', { kind: 'tool', runId: 'run' })
    const sections = conversationSections(
      conversationTimeline(
        [answer],
        [
          tool,
          { ...tool, id: 'failed', status: 'failed' },
          { ...tool, id: 'denied', status: 'denied' },
          { ...tool, id: 'approval', kind: 'approval' },
          { ...tool, id: 'other', runId: 'different' },
          { ...tool, id: 'busy', status: 'running' },
          { ...tool, id: 'later', createdAt: 5000 },
        ],
      ),
    )
    expect(
      sections.map((section) => (section.kind === 'work' ? section.elapsed : section.kind)),
    ).toEqual([
      3000,
      'activity',
      'activity',
      'activity',
      undefined,
      undefined,
      'message',
      undefined,
    ])
  })

  it('groups adjacent tools without hiding decisions or changing chronological order', () => {
    const message: Message = {
      id: 'answer',
      role: 'assistant',
      memberId: 'agent',
      content: 'Conclusion',
      createdAt: 6_000,
      status: 'complete',
    }
    const activities = [
      activity('read'),
      activity('search', { createdAt: 2_000 }),
      activity('decision', { createdAt: 4_000, kind: 'approval' }),
      activity('created', {
        createdAt: 4_500,
        agentCreation: {
          memberId: 'reviewer',
          name: 'PR Reviewer',
          role: 'reviewer',
          instructionsPreview: 'Review pull requests.',
          capabilities: [],
        },
      }),
      activity('updated', {
        createdAt: 4_750,
        agentUpdate: {
          memberId: 'reviewer',
          name: 'PR Reviewer',
          role: 'reviewer',
          instructionsPreview: 'Review pull requests carefully.',
          capabilities: [],
          changedFields: ['Instructions'],
        },
      }),
      activity('check', { createdAt: 5_000 }),
      activity('after-answer', { createdAt: 7_000 }),
    ]
    const before = structuredClone(activities)
    const sections = activitySections(conversationTimeline([message], activities))
    expect(sections.map((section) => section.kind)).toEqual([
      'activities',
      'activity',
      'activity',
      'activity',
      'activities',
      'message',
      'activities',
    ])
    expect(
      sections.flatMap((section) =>
        'items' in section ? section.items.map((item) => item.id) : [section.item.id],
      ),
    ).toEqual([
      'read',
      'search',
      'decision',
      'created',
      'updated',
      'check',
      'answer',
      'after-answer',
    ])
    expect(activities).toEqual(before)
  })

  it('summarizes completed step counts without displaying elapsed duration timers', () => {
    expect(
      activitySummary([
        activity('first', { completedAt: undefined }),
        activity('second', { createdAt: 4_000, completedAt: 66_000 }),
      ]),
    ).toEqual({ running: false, label: 'Completed 2 steps' })
  })

  it('shows running, failed and denied work without claiming successful completion', () => {
    expect(
      activitySummary([activity('running', { status: 'running', completedAt: undefined })]),
    ).toEqual({ running: true, label: 'Working on 1 step' })
    expect(activitySummary([activity('failure', { status: 'failed' })]).label).toBe(
      '1 step / includes failures',
    )
    expect(activitySummary([activity('denial', { status: 'denied' })]).label).toBe(
      '1 step / includes denied operations',
    )
  })

  it('only batches adjacent recognized reads from the same Agent and run', () => {
    const read = {
      kind: 'tool',
      runId: 'run',
      label: 'filesystem/read_text_file',
    } as const
    const sections = activitySections(
      conversationTimeline(
        [],
        [
          activity('first', read),
          activity('search', { ...read, label: 'filesystem/search_files' }),
          activity('again', { ...read, label: 'filesystem__read_text_file' }),
          activity('other-agent', { ...read, memberId: 'reviewer' }),
          activity('other-run', { ...read, runId: 'another-run' }),
          activity('command', { ...read, label: 'builtin/shell' }),
          activity('unknown', { ...read, label: 'plugin_0123456789abcdef/read_text_file' }),
        ],
      ),
    )
    expect(
      sections.map((section) =>
        'items' in section ? section.items.map(({ id }) => id) : section.item.id,
      ),
    ).toEqual([['first', 'search', 'again'], ['other-agent'], ['other-run'], 'command', 'unknown'])
    const first = sections[0]!
    expect('items' in first && toolReadSummary(first.items)).toBe(
      'Read files (2 calls) · Searched files',
    )
  })

  it('shows the same readable action for every non-MCP tool name and managed ID', () => {
    for (const [prefix, tools] of Object.entries({ app: HOST_TOOL, builtin: BUILTIN_TOOL })) {
      for (const name of Object.values(tools)) {
        const id = `${prefix}/${name}`
        const summary = describeToolCall(id, undefined, '')
        expect(summary.action, id).toMatch(/^[A-Z][^_/]+$/)
        expect(summary.action, id).not.toBe('Tool operation')
        expect(describeToolCall(name, '{"cut', ''), name).toEqual(summary)
      }
    }
  })

  it('recognizes native and custom names without relabeling same-named plugin tools', () => {
    expect(describeToolCall('builtin:ask_user', undefined, '').action).toBe('Ask user')
    for (const prefix of ['custom:', 'cohort_', 'mcp__cohort__']) {
      expect(describeToolCall(`${prefix}update_agent`, undefined, '').action).toBe('Update Agent')
    }
    expect(describeToolCall('plugin_0123456789abcdef/update_agent', undefined, '')).toEqual({
      icon: 'mcp',
      action: 'MCP',
      target: 'update_agent',
    })
  })

  it('uses the action and context of known calls without mistaking previews for writes', () => {
    const root = 'C:\\work\\relay'
    const args = JSON.stringify({ path: 'c:\\work\\relay\\src\\config.ts', dryRun: true })
    expect(describeToolCall('filesystem/edit_file', args, root)).toMatchObject({
      action: 'Preview edit',
      target: 'src/config.ts',
    })
    expect(
      describeToolCall(
        'github/pull_request_read',
        '{"owner":"example","repo":"demo","pullNumber":42,"method":"get_files"}',
        root,
      ),
    ).toMatchObject({ action: 'View PR files', target: 'example/demo#42' })
  })

  it.each(['filesystem/read_text_file', 'filesystem__read_text_file', 'filesystem/read_file'])(
    'gives %s a readable title with or without a file target',
    (label) => {
      const root = '/work/relay'
      expect(describeToolCall(label, '{"path":"/work/relay/README.md"}', root)).toEqual({
        icon: 'file',
        action: 'Read file',
        target: 'README.md',
      })
      for (const preview of [undefined, '{"path":"cut...']) {
        expect(describeToolCall(label, preview, root)).toEqual({
          icon: 'file',
          action: 'Read file',
          target: undefined,
        })
      }
    },
  )

  it.each(['filesystem_edit_file', 'filesystem__edit_file'])(
    'recognizes %s edits and previews',
    (label) => {
      expect(describeToolCall(label, '{"path":"src/app.ts"}', '')).toEqual({
        icon: 'edit',
        action: 'Edit file',
        target: 'src/app.ts',
      })
      expect(describeToolCall(label, '{"dryRun":true}', '').action).toBe('Preview edit')
    },
  )

  it.each(['builtin/shell', 'shell', 'command', 'powershell'])(
    'keeps the purpose and a short command prefix for %s',
    (label) => {
      const description = 'Check the workspace layout and verify changes. '.repeat(4).trim()
      const command = 'npm test -- ' + 'a'.repeat(80) + '\nsecond command'
      const summary = describeToolCall(label, JSON.stringify({ description, command }), '')
      expect(summary.action).toBe(description)
      expect(summary.target).toMatch(/^npm test -- a+…$/)
      expect(summary.target!.length).toBeLessThan(40)
      expect(describeToolCall(label, '{"description":"  "}', '').action).toBe('Run command')
    },
  )

  it('keeps remote and command summaries bounded to known display fields', () => {
    expect(
      describeToolCall(
        'fetch/fetch',
        '{"url":"https://user@docs.example.test/guide?token=sample#part"}',
        '',
      ),
    ).toMatchObject({ target: 'docs.example.test/guide' })
    expect(
      describeToolCall('shell', '{"command":"curl --token sample"}', '').target,
    ).toBeUndefined()
    expect(
      describeToolCall('builtin/shell', '{"command":"npm test && npm run build"}', ''),
    ).toMatchObject({ action: 'Run command', target: 'npm test && npm run build' })
    expect(
      describeToolCall(
        'plugin_0123456789abcdef/read_file',
        '{"path":"not-a-file"}',
        '',
        'Issue Tracker',
      ),
    ).toEqual({ icon: 'mcp', action: 'Issue Tracker', target: 'read_file' })
  })

  it('retains the optional activity metadata while accepting stored legacy records', () => {
    const legacy = activity('legacy', { completedAt: undefined })
    expect(activitySchema.parse(legacy).kind).toBeUndefined()
    expect(activitySchema.parse(activity('decision', { kind: 'approval' }))).toMatchObject({
      kind: 'approval',
      completedAt: 3_000,
    })
  })
})
