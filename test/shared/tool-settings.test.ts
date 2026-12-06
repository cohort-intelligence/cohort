import { describe, expect, it } from 'vitest'
import { teamSchema } from '../../src/shared/contracts'
import { defaultTeam } from '../../src/shared/team'
import { defaultToolSettings, toolSettingsSchema } from '../../src/shared/tool-settings'

describe('Tool settings compatibility', () => {
  it('keeps existing Team definitions valid and provides the baseline providers separately', () => {
    expect(teamSchema.parse(defaultTeam()).tools).toBeUndefined()
    expect(defaultToolSettings().builtins).toEqual([
      'filesystem',
      'fetch',
      'git',
      'github',
      'shell',
    ])
  })

  it('preserves all permission modes in Team import/export and rejects duplicate providers', () => {
    const tools = {
      builtins: ['shell'],
      permissions: {
        'fixture/read': 'auto',
        'fixture/write': 'ask',
        'builtin/shell': 'ask_once',
        'fixture/blocked': 'deny',
      },
    }
    expect(teamSchema.parse(JSON.parse(JSON.stringify({ ...defaultTeam(), tools }))).tools).toEqual(
      tools,
    )
    expect(() =>
      toolSettingsSchema.parse({ builtins: ['shell', 'shell'], permissions: {} }),
    ).toThrow('unique')
  })
})
