import { describe, expect, it } from 'vitest'
import { emptyState } from '../../src/main/workspace/store'
import { COMMAND } from '../../src/shared/command-types'
import { commandSchema, executionSchema, persistentStateSchema } from '../../src/shared/contracts'
import { isUnmergedGitStatus } from '../../src/shared/git-status'
import { HOST_TOOL } from '../../src/shared/host-tool-names'

describe('discussion execution protocol', () => {
  it('exposes invocations rather than task delivery states', () => {
    expect(executionSchema.shape.status.options).toEqual([
      'running',
      'complete',
      'failed',
      'interrupted',
    ])
    expect(Object.values(COMMAND)).not.toContain('approve-task')
    expect(Object.values(COMMAND)).not.toContain('integrate-task')
    expect(Object.values(HOST_TOOL)).not.toContain('propose_task')
    expect(Object.values(HOST_TOOL)).toContain('project_diff')
    expect(commandSchema.options.map((schema) => schema.shape.type.value).sort()).toEqual(
      Object.values(COMMAND).sort(),
    )
    expect(persistentStateSchema.parse(emptyState()).version).toBe(2)
  })
  it('rejects removed workflow commands and requires discussion ownership for checks', () => {
    for (const type of [
      'propose-task',
      'approve-task',
      'accept-task',
      'integrate-task',
      'review-delivery',
    ])
      expect(
        commandSchema.safeParse({ type, taskId: 'task', discussionId: 'discussion' }).success,
      ).toBe(false)
    expect(
      commandSchema.parse({ type: 'run-check', discussionId: 'discussion', name: 'test' }),
    ).toEqual({ type: 'run-check', discussionId: 'discussion', name: 'test' })
  })
  it('recognizes only real unmerged Git statuses', () => {
    for (const code of ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
      expect(isUnmergedGitStatus(code)).toBe(true)
    for (const code of [' M', '??', 'A ', '']) expect(isUnmergedGitStatus(code)).toBe(false)
  })
})
