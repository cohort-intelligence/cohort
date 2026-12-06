import { describe, expect, it } from 'vitest'
import { defaultTeam } from '../../src/shared/team'
import { PERSONAL_SPACE_ID } from '../../src/shared/personal'
import type { Discussion, Project } from '../../src/shared/contracts'
import {
  buildSlashCommands,
  filterSlashCommands,
  normalizeSkillSlug,
  parsePermissionsArgument,
  parseSlashInput,
  unavailableBuiltinReason,
} from '../../src/shared/slash-commands'

function sampleProject(options: { personal?: boolean; git?: boolean } = {}): Project {
  const team = defaultTeam()
  team.plugins = [
    {
      id: 'skill-audit',
      type: 'skill',
      name: 'Security Audit',
      directory: '/skills/security-audit',
      enabled: true,
    },
    {
      id: 'skill-review-collision',
      type: 'skill',
      name: 'Review',
      directory: '/skills/review',
      enabled: true,
    },
    {
      id: 'skill-disabled',
      type: 'skill',
      name: 'Disabled Skill',
      directory: '/skills/disabled',
      enabled: false,
    },
    {
      id: 'skill-unassigned',
      type: 'skill',
      name: 'Unassigned Skill',
      directory: '/skills/unassigned',
      enabled: true,
    },
  ]
  team.members[0]!.plugins = ['skill-audit', 'skill-review-collision', 'skill-disabled']
  return {
    id: options.personal ? PERSONAL_SPACE_ID : 'project-1',
    path: '/repo',
    name: options.personal ? 'Instant' : 'Demo Repo',
    branch: options.git === false ? null : 'main',
    workspace:
      options.personal || options.git === false
        ? undefined
        : {
            id: 'ws-1',
            path: '/repo',
            repositoryPath: '/repo',
            branch: 'main',
            head: 'abc123',
          },
    team,
    files: [],
    changes: [],
    scripts: {},
    scanError: null,
    lastOpenedAt: 0,
    codeState: { id: 'cs-1', head: 'abc123', capturedAt: 0, fileCount: 0 },
  }
}

function sampleDiscussion(project: Project, messages: Discussion['messages'] = []): Discussion {
  return {
    id: 'disc-1',
    projectId: project.id,
    title: 'Demo discussion',
    titleSource: 'user',
    memberId: project.team.members[0]!.id,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    contextFiles: [],
    messages,
    status: 'idle',
    error: null,
  }
}

describe('slash command parsing and catalog', () => {
  it('distinguishes slash commands from plain text and multi-slash paths', () => {
    expect(parseSlashInput('hello world')).toEqual({ kind: 'none' })
    expect(parseSlashInput('check /compact later')).toEqual({ kind: 'none' })
    expect(parseSlashInput('/src/main/index.ts')).toEqual({ kind: 'path' })
    expect(parseSlashInput('/api/v1/users')).toEqual({ kind: 'path' })
    expect(parseSlashInput('/')).toEqual({
      kind: 'command',
      name: '',
      rawName: '',
      args: '',
      hasWhitespace: false,
      tokenEnd: 1,
    })
    expect(parseSlashInput('/Compact focus on auth')).toEqual({
      kind: 'command',
      name: 'compact',
      rawName: 'Compact',
      args: 'focus on auth',
      hasWhitespace: true,
      tokenEnd: 8,
    })
  })

  it('normalizes ASCII and Unicode skill slugs with fallback', () => {
    expect(normalizeSkillSlug('Security Audit / v2', 'id-1')).toBe('security-audit-v2')
    expect(normalizeSkillSlug('代码 审查', 'id-2')).toBe('代码-审查')
    expect(normalizeSkillSlug('   ', 'My_Skill')).toBe('my_skill')
  })

  it('builds project commands with assigned enabled skills and collision fallback', () => {
    const project = sampleProject({ git: true })
    const discussion = sampleDiscussion(project, [
      {
        id: 'm1',
        role: 'user',
        memberId: null,
        recipientId: 'coordinator',
        content: 'Check the code',
        createdAt: 1,
        status: 'complete',
      },
    ])
    const commands = buildSlashCommands({
      project,
      discussion,
      member: project.team.members[0],
      run: undefined,
      authenticated: true,
      requiresCopilot: true,
      pending: false,
      canFollowUp: false,
    })

    expect(commands.map((item) => item.name)).toEqual([
      'compact',
      'review',
      'new',
      'model',
      'permissions',
      'diff',
      'security-audit',
      'skill:review',
    ])
    expect(commands.find((item) => item.name === 'compact')?.disabled).toBe(false)
    expect(commands.find((item) => item.name === 'security-audit')?.skill).toEqual({
      id: 'skill-audit',
      name: 'Security Audit',
    })
    expect(commands.find((item) => item.name === 'skill:review')?.skill).toEqual({
      id: 'skill-review-collision',
      name: 'Review',
    })
  })

  it('hides Git-only commands in Instant and explains scope when invoked directly', () => {
    const project = sampleProject({ personal: true })
    const discussion = sampleDiscussion(project)
    const commands = buildSlashCommands({
      project,
      discussion,
      member: project.team.members[0],
      run: undefined,
      authenticated: true,
      requiresCopilot: true,
      pending: false,
      canFollowUp: false,
    })

    expect(commands.map((item) => item.name)).not.toContain('diff')
    expect(commands.map((item) => item.name)).not.toContain('review')
    expect(commands.find((item) => item.name === 'compact')?.disabled).toBe(true)
    expect(unavailableBuiltinReason('diff', { project, discussion, run: undefined })).toMatch(
      /Git project/,
    )
    expect(unavailableBuiltinReason('stop', { project, discussion, run: undefined })).toMatch(
      /no active response/i,
    )
  })

  it('includes /stop while the discussion has an active user run and disables /compact', () => {
    const project = sampleProject({ git: true })
    const discussion = sampleDiscussion(project, [
      {
        id: 'm1',
        role: 'user',
        memberId: null,
        recipientId: 'coordinator',
        content: 'Run tests',
        createdAt: 1,
        status: 'complete',
      },
    ])
    const run = {
      projectId: project.id,
      discussionId: discussion.id,
      runId: 'run-1',
      memberId: 'coordinator',
      owner: 'user' as const,
      phase: 'discussion' as const,
      startedAt: 1,
    }
    const commands = buildSlashCommands({
      project,
      discussion,
      member: project.team.members[0],
      run,
      authenticated: true,
      requiresCopilot: true,
      pending: false,
      canFollowUp: true,
    })

    expect(commands[0]?.name).toBe('stop')
    expect(commands[0]?.disabled).toBeFalsy()
    expect(commands.find((item) => item.name === 'compact')?.disabled).toBe(true)
    expect(commands.find((item) => item.name === 'diff')?.disabled).toBeFalsy()
  })

  it('filters commands by prefix and parses permission mode arguments', () => {
    const project = sampleProject({ git: true })
    const discussion = sampleDiscussion(project)
    const commands = buildSlashCommands({
      project,
      discussion,
      member: project.team.members[0],
      run: undefined,
      authenticated: true,
      requiresCopilot: true,
      pending: false,
      canFollowUp: false,
    })

    expect(filterSlashCommands(commands, 'rev').map((item) => item.name)).toEqual([
      'review',
      'skill:review',
    ])
    expect(parsePermissionsArgument('')).toEqual({ kind: 'open' })
    expect(parsePermissionsArgument('manual')).toEqual({ kind: 'mode', mode: 'manual' })
    expect(parsePermissionsArgument('allow-all')).toEqual({ kind: 'mode', mode: 'allow_all' })
    expect(parsePermissionsArgument('bogus')).toEqual({ kind: 'invalid' })
  })
})
