import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProviderFields } from '../../../src/renderer/providers/ProviderFields'
import { ProviderContext } from '../../../src/renderer/providers/ProviderContext'
import {
  resolveProvider,
  runtimeImageGuidance,
} from '../../../src/renderer/providers/provider-settings'
import { withTeamProvider } from '../../../src/renderer/providers/runtime-settings'
import { defaultTeam } from '../../../src/shared/team'
import type { ProviderProfile } from '../../../src/shared/provider-profiles'
import { inferSkillSource } from '../../../src/renderer/plugins/usePluginImport'

describe('Provider selection', () => {
  it('lists official accounts and exact named profiles separately and never remaps missing profiles', () => {
    const profiles: ProviderProfile[] = ['Team', 'Personal'].map((name) => ({
      id: name,
      name: `Claude - ${name}`,
      environmentNames: ['ANTHROPIC_API_KEY'],
      provider: { type: 'anthropic', baseUrl: 'https://example.invalid' },
    }))
    const missing = { type: 'profile', id: 'missing' } as const
    const markup = renderToStaticMarkup(
      createElement(ProviderContext.Provider, {
        value: profiles,
        children: createElement(ProviderFields, { value: missing, change() {} }),
      }),
    )
    expect(markup).toContain('Official accounts')
    expect(markup).toContain('Claude Code account')
    expect(markup).toContain('value="profile:Team"')
    expect(markup).toContain('value="profile:Personal"')
    expect(markup).toContain('Unavailable connection (missing)')
    expect(markup).not.toContain('example.invalid')
    expect(resolveProvider(missing, profiles)).toBeNull()
  })

  it('resets inherited models without changing the model for explicitly bound Agents', () => {
    const team = defaultTeam()
    const first = team.members[0]!
    team.members = [
      { ...first, model: 'inherited-override' },
      {
        ...first,
        id: 'explicit',
        settingsMode: 'explicit',
        provider: { type: 'copilot' },
        model: 'keep',
      },
    ]
    const result = withTeamProvider(team, { type: 'codex' })
    expect(result.defaults.model).toBeNull()
    expect(result.members[0]!.model).toBeNull()
    expect(result.members[1]).toEqual(team.members[1])
  })

  it('warns about Claude images and an optional catalogue capability', () => {
    expect(runtimeImageGuidance('claude-code', [{}], undefined)).toContain('Claude Code')
    expect(runtimeImageGuidance('copilot', [{}], { supportsVision: false })).toContain(
      'does not support',
    )
    expect(runtimeImageGuidance('copilot', [{}], undefined)).toBeNull()
  })

  it('infers local and GitHub Skill sources', () => {
    expect(inferSkillSource(' github.com/org/repo ')).toEqual({
      type: 'github',
      value: 'https://github.com/org/repo',
    })
    expect(inferSkillSource('Q:\\local\\skills')).toEqual({
      type: 'local',
      value: 'Q:\\local\\skills',
    })
  })
})
