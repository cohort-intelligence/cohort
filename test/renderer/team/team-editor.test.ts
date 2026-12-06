import { describe, expect, it, vi } from 'vitest'
import {
  duplicateAgentDraft,
  newPlugin,
  newTeamMember,
  newAgentDraft,
  normalizePluginFields,
  removePlugin,
  teamDefinitionInput,
} from '../../../src/renderer/team/team-editor'
import { defaultTeam } from '../../../src/shared/team'
import { TEAM_LIMITS } from '../../../src/shared/team-values'
import { effectiveModel, effectivePluginIds } from '../../../src/shared/agent-settings'

describe('Team editor helpers', () => {
  it('prefills a quick-create draft once without retaining Team defaults or shared mutable selections', () => {
    const team = defaultTeam()
    team.defaults.model = 'initial-model'
    team.defaults.plugins = ['shared-skill']
    const connection = { type: 'profile' as const, id: 'initial-connection' }
    team.members[0]!.provider = connection
    team.defaults.provider = structuredClone(team.members[0]!.provider)
    team.tools = { builtins: ['filesystem'], permissions: {} }
    const draft = newAgentDraft(team)
    expect(draft).toMatchObject({
      name: '',
      prompt: '',
      settingsMode: 'explicit',
      provider: connection,
      plugins: [],
      tools: { builtins: ['filesystem'], disabled: [] },
    })
    team.defaults.model = 'changed-model'
    connection.id = 'changed-connection'
    team.tools.builtins.push('shell')
    expect(draft.provider).toMatchObject({ id: 'initial-connection' })
    expect(draft.tools?.builtins).toEqual(['filesystem'])
    expect([...effectivePluginIds(team, draft)]).toEqual([])
    expect(effectiveModel(team, draft)).toBe('initial-model')
  })

  it('duplicates an agent into an explicit draft with copied capabilities and safe role/name', () => {
    const team = defaultTeam()
    team.defaults.model = 'team-model'
    team.defaults.plugins = ['default-skill', 'excluded-skill']
    team.tools = { builtins: ['filesystem', 'shell'], permissions: {} }
    const source = {
      id: 'reviewer',
      name: 'Code Reviewer',
      role: 'reviewer' as const,
      prompt: 'Audit diffs carefully.',
      model: 'gpt-5',
      reasoningEffort: 'high' as const,
      plugins: ['custom-mcp'],
      excludedPlugins: ['excluded-skill'],
      tools: { builtins: ['filesystem' as const], disabled: ['delete_file'] },
    }
    team.members.push(source)

    const copy = duplicateAgentDraft(team, source)
    expect(copy.id).not.toBe(source.id)
    expect(copy).toMatchObject({
      name: 'Code Reviewer copy',
      role: 'reviewer',
      prompt: 'Audit diffs carefully.',
      settingsMode: 'explicit',
      model: 'gpt-5',
      reasoningEffort: 'high',
      plugins: ['default-skill', 'custom-mcp'],
      tools: { builtins: ['filesystem'], disabled: ['delete_file'] },
    })

    const longCoordinator = { ...team.members[0]!, name: 'C'.repeat(TEAM_LIMITS.memberName) }
    const coordinatorCopy = duplicateAgentDraft(team, longCoordinator)
    expect(coordinatorCopy.role).toBe('specialist')
    expect(coordinatorCopy.name.length).toBeLessThanOrEqual(TEAM_LIMITS.memberName)
    expect(coordinatorCopy.name.endsWith(' copy')).toBe(true)
  })

  it('creates the same incomplete editable members and Plugin definitions', () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000')
    try {
      expect(newTeamMember()).toEqual({
        id: '00000000-0000-4000-8000-000000000000',
        name: 'New member',
        role: 'specialist',
        prompt: '',
        model: null,
        reasoningEffort: null,
        plugins: [],
      })
      expect(newPlugin('skill')).toMatchObject({ name: 'New skill', enabled: false, directory: '' })
      expect(newPlugin('mcp')).toMatchObject({
        name: 'New MCP',
        enabled: false,
        transport: 'stdio',
        command: '',
        args: [],
        url: '',
        environment: [],
      })
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('removes definitions and assignments together without changing other fields', () => {
    const team = defaultTeam()
    team.plugins = [
      { id: 'one', name: 'One', enabled: false, type: 'skill', directory: 'dir' },
      { id: 'two', name: 'Two', enabled: false, type: 'skill', directory: 'dir' },
    ]
    team.defaults.plugins = ['one', 'two']
    team.members[0]!.plugins = ['two', 'one']
    team.members[0]!.excludedPlugins = ['one']
    const next = removePlugin(team, 'one')
    expect(next.plugins).toEqual([team.plugins[1]])
    expect(next.defaults.plugins).toEqual(['two'])
    expect(next.members[0]?.plugins).toEqual(['two'])
    expect(next.members[0]?.excludedPlugins).toEqual([])
    expect(team.members[0]?.plugins).toEqual(['two', 'one'])
  })

  it('normalizes only empty MCP args and trims environment names, not args or skill directories', () => {
    const team = defaultTeam()
    const skill = {
      id: 'skill',
      name: 'Skill',
      type: 'skill' as const,
      enabled: false,
      directory: ' dir ',
    }
    team.plugins = [
      skill,
      {
        id: 'mcp',
        name: 'MCP',
        type: 'mcp',
        enabled: false,
        transport: 'stdio',
        command: 'command',
        args: ['', ' ', ' --flag '],
        url: '',
        environment: ['', ' A ', ' '],
      },
    ]
    const normalized = normalizePluginFields(team)
    expect(normalized.plugins[0]).toBe(skill)
    expect(normalized.plugins[1]).toMatchObject({ args: [' ', ' --flag '], environment: ['A'] })
    expect(team.plugins[1]).toMatchObject({ args: ['', ' ', ' --flag '] })
  })

  it('chooses unnormalized advanced JSON or normalized cards and retains JSON parse errors', () => {
    const team = defaultTeam()
    expect(teamDefinitionInput(team, false, 'invalid')).toEqual({ definition: team, error: null })
    const configuration = '{ "plugins": [{ "args": [""] }] }'
    expect(teamDefinitionInput(team, true, configuration)).toEqual({
      definition: { plugins: [{ args: [''] }] },
      error: null,
    })
    expect(teamDefinitionInput(team, true, 'invalid').error).toMatch(/^Invalid JSON: /)
  })
})
