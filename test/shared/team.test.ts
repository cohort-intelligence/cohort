import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  commandSchema,
  discussionSchema,
  MAX_TEAM_MEMBERS,
  projectSchema,
  teamSchema,
} from '../../src/shared/contracts'
import { defaultTeam } from '../../src/shared/team'
import { COORDINATOR_INITIAL_PROMPT } from '../../src/shared/team-prompts'

describe('Coordinator-led teams', () => {
  it('predefines only the coordinator, has no team name field, and accepts user-defined specialists', () => {
    const team = defaultTeam()
    expect(team).not.toHaveProperty('name')
    expect(() => teamSchema.parse({ ...team, name: 'Legacy team' })).toThrow()
    expect(team.members.map((member) => member.role)).toEqual(['coordinator'])
    expect(teamSchema.parse(team)).toEqual(team)
    team.members.push({
      id: 'research',
      name: 'Research',
      role: 'specialist',
      prompt: 'Investigate the relevant code.',
      model: null,
      plugins: [],
    })
    expect(teamSchema.parse(team).members).toHaveLength(2)
  })

  it('makes the Coordinator autonomous while retaining evidence and permission boundaries', () => {
    expect(defaultTeam().members[0]!.prompt).toBe(COORDINATOR_INITIAL_PROMPT)
    expect(COORDINATOR_INITIAL_PROMPT).toContain('Handle simple requests yourself')
    expect(COORDINATOR_INITIAL_PROMPT).toContain('reuse existing members or add focused members')
    expect(COORDINATOR_INITIAL_PROMPT).toContain('create_agent')
    expect(COORDINATOR_INITIAL_PROMPT).toContain('list_agent_capabilities')
    expect(COORDINATOR_INITIAL_PROMPT).toContain('update_agent')
    expect(COORDINATOR_INITIAL_PROMPT).toContain('remove_agent')
    expect(COORDINATOR_INITIAL_PROMPT).toContain(
      'No workflow approval, acceptance or application step is needed',
    )
    expect(COORDINATOR_INITIAL_PROMPT).toContain(
      'call_agent to delegate concrete work or independent review',
    )
    expect(COORDINATOR_INITIAL_PROMPT).toContain(
      'continue after member results to resolve blockers and verify the outcome',
    )
    expect(COORDINATOR_INITIAL_PROMPT).toContain(
      'do not force every question through a fixed pipeline',
    )
    expect(COORDINATOR_INITIAL_PROMPT).toContain(
      'Do not commit, push, publish or deploy unless the user specifically requests it',
    )
  })

  it('enforces eight total members and exactly one coordinator', () => {
    const team = defaultTeam()
    for (let index = 1; index < MAX_TEAM_MEMBERS; index++) {
      team.members.push({
        id: `specialist-${index}`,
        name: `Specialist ${index}`,
        role: 'specialist',
        prompt: 'Follow the approved scope.',
        model: null,
        plugins: [],
      })
    }
    expect(teamSchema.parse(team).members).toHaveLength(8)
    expect(() =>
      teamSchema.parse({
        ...team,
        members: [...team.members, { ...team.members[1]!, id: 'ninth' }],
      }),
    ).toThrow(/at most 8/)
    expect(() => teamSchema.parse({ ...team, members: team.members.slice(1) })).toThrow(
      /exactly one coordinator/,
    )
    expect(() =>
      teamSchema.parse({
        ...team,
        members: [team.members[0], { ...team.members[0]!, id: 'second-coordinator' }],
      }),
    ).toThrow(/exactly one coordinator/)
  })

  it('keeps explicit fresh Instant entry separate from scope-only history navigation', () => {
    expect(commandSchema.parse({ type: 'start-instant' })).toEqual({ type: 'start-instant' })
    expect(commandSchema.parse({ type: 'select-personal' })).toEqual({ type: 'select-personal' })
    expect(() => commandSchema.parse({ type: 'start-instant', projectId: 'repository' })).toThrow()
    expect(() => commandSchema.parse({ type: 'start-instant', discussionId: 'old-chat' })).toThrow()
  })

  it('allows unnamed creation and preserves legacy discussion titles as user-provided', () => {
    expect(commandSchema.parse({ type: 'create-discussion', projectId: 'project' })).toEqual({
      type: 'create-discussion',
      projectId: 'project',
    })
    expect(
      discussionSchema.parse({
        id: 'discussion',
        projectId: 'project',
        title: 'Existing title',
        memberId: 'coordinator',
        createdAt: 0,
        updatedAt: 0,
        archived: false,
        contextFiles: [],
        messages: [],
        status: 'idle',
        error: null,
      }).titleSource,
    ).toBe('user')
  })

  it('rejects oversized teams in both configuration and persisted projects', () => {
    const team = defaultTeam()
    for (let index = 1; index < 12; index++) {
      team.members.push({
        id: `specialist-${index}`,
        name: `Specialist ${index}`,
        role: 'specialist',
        prompt: 'Provide focused expertise.',
        model: null,
        plugins: [],
      })
    }
    expect(() => projectSchema.shape.team.parse(team)).toThrow(/at most 8/)
    expect(() => teamSchema.parse(team)).toThrow(/at most 8/)
    expect(() => commandSchema.parse({ type: 'save-team', projectId: 'project', team })).toThrow(
      /at most 8/,
    )
  })

  it('round-trips SDK-aligned member settings and rejects unsupported harnesses and effort values', () => {
    const team = defaultTeam()
    team.members[0] = {
      ...team.members[0]!,
      model: 'reasoning-model',
      reasoningEffort: 'xhigh',
    }
    expect(teamSchema.parse(team).members[0]).toMatchObject({
      model: 'reasoning-model',
      reasoningEffort: 'xhigh',
    })
    expect(() =>
      teamSchema.parse({
        ...team,
        members: [{ ...team.members[0], harness: 'unsupported' }],
      }),
    ).toThrow()
    expect(() =>
      teamSchema.parse({
        ...team,
        members: [{ ...team.members[0], reasoningEffort: 'automatic' }],
      }),
    ).toThrow()
    expect(teamSchema.parse(defaultTeam()).members[0]!.reasoningEffort).toBeUndefined()
  })

  it('keeps team.spec.example.yaml valid against the strict Team schema', async () => {
    const content = await readFile(resolve('team.spec.example.yaml'), 'utf8')
    const parsed = teamSchema.parse(parse(content))
    expect(parsed.members).toHaveLength(1)
    expect(parsed.members[0]!.role).toBe('coordinator')
  })
})
