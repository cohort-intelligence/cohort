import { describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import { teamSchema } from '../../src/shared/contracts'
import { defaultTeam } from '../../src/shared/team'
import {
  assignPlugin,
  effectiveAgentTools,
  effectiveModel,
  effectivePluginIds,
  effectiveProvider,
} from '../../src/shared/agent-settings'
import { agentDraftStale, createAgentCardDraft } from '../../src/shared/agent-drafts'
import { modelProviderSchema, type ModelProvider } from '../../src/shared/model-provider'
import { effortError } from '../../src/renderer/team/MemberRuntimeFields'

const custom: ModelProvider = { type: 'profile', id: 'custom-responses' }

describe('effective per-Agent settings', () => {
  it('keeps explicitly configured Agents independent of later Team model and Plugin defaults', () => {
    const team = defaultTeam()
    team.plugins = [
      { id: 'shared', name: 'Shared', type: 'skill', directory: 'shared', enabled: true },
      { id: 'later', name: 'Later', type: 'skill', directory: 'later', enabled: true },
    ]
    team.defaults.plugins = ['shared']
    const member = teamSchema.parse({
      ...team,
      members: [
        {
          ...team.members[0]!,
          settingsMode: 'explicit',
          provider: { type: 'copilot' },
          model: null,
          plugins: [],
        },
      ],
    }).members[0]!
    expect(effectiveModel(team, member)).toBeNull()
    expect([...effectivePluginIds(team, member)]).toEqual([])
    const selected = assignPlugin(team, member, 'shared', true)
    expect(selected.plugins).toEqual(['shared'])
    team.defaults.model = 'changed-default'
    team.defaults.plugins = ['later']
    expect(effectiveModel(team, selected)).toBeNull()
    expect([...effectivePluginIds(team, selected)]).toEqual(['shared'])
    expect([...effectivePluginIds(team, assignPlugin(team, selected, 'shared', false))]).toEqual([])
    expect(
      teamSchema.safeParse({
        ...team,
        members: [{ ...member, harness: undefined }],
      }).success,
    ).toBe(false)
  })

  it('preserves legacy Teams and only inherits a model from the same Provider', () => {
    const team = teamSchema.parse(defaultTeam())
    const member = team.members[0]!
    expect(effectiveProvider(team, member)).toEqual({ type: 'copilot' })
    expect(effectiveModel(team, member)).toBeNull()
    team.defaults.model = 'managed-model'
    member.provider = custom
    expect(effectiveModel(team, member)).toBeNull()
    team.defaults.provider = custom
    team.defaults.model = 'vendor-model'
    member.provider = null
    expect(effectiveModel(team, member)).toBe('vendor-model')
    expect(effectiveProvider(team, member)).toEqual(custom)
    member.provider = { type: 'copilot' }
    expect(effectiveModel(team, member)).toBeNull()
    expect(teamSchema.parse(team).version).toBe(1)
  })

  it('round-trips runtime settings, Skill opt-outs and tool overrides through Team JSON and YAML', () => {
    const team = defaultTeam()
    team.defaults.provider = custom
    team.defaults.model = 'shared-model'
    team.plugins = [
      {
        id: 'shared',
        name: 'Shared skill',
        type: 'skill',
        enabled: true,
        directory: '/tmp/shared-skill',
      },
    ]
    team.defaults.plugins = ['shared']
    team.members[0] = {
      ...team.members[0]!,
      provider: { type: 'profile', id: 'local-endpoint' },
      model: 'local-model',
      reasoningEffort: 'high',
      excludedPlugins: ['shared'],
      tools: { builtins: ['filesystem'], disabled: ['app/project_diff'] },
    }
    for (const restored of [JSON.parse(JSON.stringify(team)), parse(stringify(team))]) {
      expect(teamSchema.parse(restored)).toEqual(team)
    }
  })

  it('can exclude inherited Skills for one Agent without editing shared assignments', () => {
    const team = defaultTeam()
    team.defaults.plugins = ['shared']
    const member = team.members[0]!
    const excluded = assignPlugin(team, member, 'shared', false)
    expect(excluded.plugins).toEqual([])
    expect(excluded.excludedPlugins).toEqual(['shared'])
    expect([...effectivePluginIds(team, excluded)]).toEqual([])
    expect([...effectivePluginIds(team, member)]).toEqual(['shared'])
    const restored = assignPlugin(team, excluded, 'shared', true)
    expect([...effectivePluginIds(team, restored)]).toEqual(['shared'])
    expect(restored.plugins).toEqual([])
    expect(assignPlugin(team, restored, 'extra', true).plugins).toEqual(['extra'])
    expect(team.defaults.plugins).toEqual(['shared'])
  })

  it('narrows tool availability without weakening Team permissions or changing shared defaults', () => {
    const team = defaultTeam()
    team.tools = {
      builtins: ['filesystem', 'shell'],
      permissions: { 'filesystem/write_file': 'deny' },
    }
    const member = {
      ...team.members[0]!,
      tools: { builtins: ['filesystem', 'git'] as const, disabled: ['app/project_diff'] },
    }
    const effective = effectiveAgentTools(team, {
      ...member,
      tools: { ...member.tools, builtins: [...member.tools.builtins] },
    })
    expect(effective).toEqual({
      settings: { builtins: ['filesystem'], permissions: { 'filesystem/write_file': 'deny' } },
      disabled: ['app/project_diff'],
    })
    expect(effectiveAgentTools(team, team.members[0]!).settings.builtins).toEqual([
      'filesystem',
      'shell',
    ])
    expect(
      effectiveAgentTools(team, { ...team.members[0]!, tools: { builtins: [] } }).settings.builtins,
    ).toEqual([])
    expect(team.tools.builtins).toEqual(['filesystem', 'shell'])
  })

  it('checks reasoning on the effective inherited model and keeps BYOK capabilities separate', () => {
    const team = defaultTeam()
    team.defaults.model = 'managed-model'
    const member = { ...team.members[0]!, reasoningEffort: 'high' as const }
    const connection = {
      status: 'ready' as const,
      authenticated: true,
      error: null,
      models: [
        {
          id: 'managed-model',
          name: 'Managed',
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['high' as const],
        },
      ],
    }
    expect(effortError(member, connection, team)).toBeNull()
    const profiles = [
      {
        id: 'custom-responses',
        name: 'Custom Responses',
        provider: {
          type: 'openai',
          baseUrl: 'https://models.invalid/v1',
          wireApi: 'responses',
        } as const,
        environmentNames: [],
      },
    ]
    expect(effortError({ ...member, provider: custom }, connection, team, profiles)).toContain(
      'choose a model',
    )
    expect(
      effortError(
        { ...member, provider: custom, model: 'vendor-model' },
        connection,
        team,
        profiles,
      ),
    ).toBeNull()
    expect(effortError({ ...member, model: 'unknown' }, connection, team)).toContain(
      'choose an available model',
    )
  })

  it('detects inherited Provider and tool changes while allowing unrelated default model updates', () => {
    const team = defaultTeam()
    const member = team.members[0]!
    const draft = createAgentCardDraft(team, member)
    expect(
      agentDraftStale(draft, { ...team, defaults: { ...team.defaults, provider: custom } }, member),
    ).toBe(true)
    expect(
      agentDraftStale(
        draft,
        { ...team, defaults: { ...team.defaults, model: 'new-model' } },
        member,
      ),
    ).toBe(false)
    expect(
      agentDraftStale(draft, { ...team, tools: { builtins: [], permissions: {} } }, member),
    ).toBe(true)
  })

  it('rejects credential values, unsupported Harnesses and unknown excluded Plugin IDs', () => {
    expect(modelProviderSchema.safeParse({ ...custom, apiKey: 'must-not-be-stored' }).success).toBe(
      false,
    )
    for (const baseUrl of [
      'https://user:password@example.invalid/v1',
      'https://example.invalid/v1?key=secret',
      'file:///tmp/model',
    ])
      expect(modelProviderSchema.safeParse({ ...custom, baseUrl }).success).toBe(false)
    expect(modelProviderSchema.safeParse({ ...custom, apiKeyEnv: 'not-an-env-name' }).success).toBe(
      false,
    )
    const team = defaultTeam()
    expect(teamSchema.safeParse({ ...team, harness: 'unsupported-harness' }).success).toBe(false)
    expect(
      teamSchema.safeParse({
        ...team,
        members: [{ ...team.members[0], excludedPlugins: ['missing'] }],
      }).success,
    ).toBe(false)
  })
})
