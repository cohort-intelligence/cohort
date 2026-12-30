import { describe, expect, it } from 'vitest'
import { defaultTeam } from '../../src/shared/team'
import { COMMAND } from '../../src/shared/command-types'
import { commandSchema } from '../../src/shared/contracts'
import {
  defaultGlobalSettings,
  globalSettingsSchema,
  repositorySettingsSchema,
} from '../../src/shared/settings'

describe('Settings models', () => {
  it('defines validated application defaults and every appearance option', () => {
    expect(defaultGlobalSettings()).toEqual({
      version: 1,
      appearance: 'system',
      reduceTransparency: false,
      surfaceTransparency: 25,
      checkForUpdatesOnStartup: true,
      terminalFontFamily: null,
      providers: [],
      plugins: [],
      agentTemplates: [],
    })
    for (const appearance of ['system', 'light', 'dark'])
      expect(globalSettingsSchema.parse({ version: 1, appearance }).appearance).toBe(appearance)
    expect(globalSettingsSchema.safeParse({ version: 1, appearance: 'auto' }).success).toBe(false)
    expect(globalSettingsSchema.safeParse({ version: 2 }).success).toBe(false)
    expect(globalSettingsSchema.safeParse({ version: 1, typo: true }).success).toBe(false)
  })

  it('only accepts reusable member fields and unique plugin references in Agent templates', () => {
    const plugin = { id: 'issues', type: 'mcp', name: 'Issues' }
    const template = {
      id: crypto.randomUUID(),
      revision: 0,
      name: 'Reviewer',
      description: '',
      prompt: 'Review changes.',
      plugins: [plugin],
    }
    const save = (changes: object) =>
      commandSchema.safeParse({
        type: COMMAND.saveAgentTemplate,
        template: { ...template, ...changes },
      })
    expect(save({}).success).toBe(true)
    for (const changes of [
      { id: 'invalid' },
      { role: 'coordinator' },
      { revision: -1 },
      { prompt: ' ' },
      { tools: {} },
      { provider: { type: 'copilot' } },
      { plugins: [plugin, plugin] },
      { plugins: [{ ...plugin, credentials: {} }] },
    ])
      expect(save(changes).success).toBe(false)
    const saved = { ...template, revision: 1 }
    for (const agentTemplates of [[template], [saved, saved]])
      expect(globalSettingsSchema.safeParse({ version: 1, agentTemplates }).success).toBe(false)
  })

  it('accepts a single terminal font family or Automatic and rejects invalid settings', () => {
    for (const terminalFontFamily of ['Hack Nerd Font Mono', 'Font "Name", Mono', null]) {
      expect(
        globalSettingsSchema.parse({ version: 1, terminalFontFamily }).terminalFontFamily,
      ).toBe(terminalFontFamily)
      expect(commandSchema.parse({ type: COMMAND.saveTerminalFont, terminalFontFamily })).toEqual({
        type: COMMAND.saveTerminalFont,
        terminalFontFamily,
      })
    }
    for (const terminalFontFamily of [' ', 'Line\nBreak', 'a'.repeat(201), 42]) {
      expect(globalSettingsSchema.safeParse({ version: 1, terminalFontFamily }).success).toBe(false)
      expect(
        commandSchema.safeParse({ type: COMMAND.saveTerminalFont, terminalFontFamily }).success,
      ).toBe(false)
    }
  })

  it.each([false, true])(
    'validates reduced transparency %s in settings and commands',
    (enabled) => {
      expect(
        globalSettingsSchema.parse({ version: 1, reduceTransparency: enabled }).reduceTransparency,
      ).toBe(enabled)
      expect(
        commandSchema.parse({ type: COMMAND.saveTransparency, reduceTransparency: enabled }),
      ).toEqual({ type: COMMAND.saveTransparency, reduceTransparency: enabled })
    },
  )

  it.each(['true', 'false', 0, 1, null, undefined])(
    'rejects invalid transparency command value %j',
    (value) => {
      expect(
        commandSchema.safeParse({ type: COMMAND.saveTransparency, reduceTransparency: value })
          .success,
      ).toBe(false)
      if (value !== undefined)
        expect(
          globalSettingsSchema.safeParse({ version: 1, reduceTransparency: value }).success,
        ).toBe(false)
    },
  )

  it('validates surface transparency range in settings and commands', () => {
    for (const surfaceTransparency of [0, 25, 45, 70]) {
      expect(
        globalSettingsSchema.parse({ version: 1, surfaceTransparency }).surfaceTransparency,
      ).toBe(surfaceTransparency)
      expect(
        commandSchema.parse({ type: COMMAND.saveSurfaceTransparency, surfaceTransparency }),
      ).toEqual({ type: COMMAND.saveSurfaceTransparency, surfaceTransparency })
    }
    for (const surfaceTransparency of [-1, 71, 25.5, '25', null]) {
      expect(globalSettingsSchema.safeParse({ version: 1, surfaceTransparency }).success).toBe(
        false,
      )
      expect(
        commandSchema.safeParse({ type: COMMAND.saveSurfaceTransparency, surfaceTransparency })
          .success,
      ).toBe(false)
    }
  })

  it('validates the startup update check setting and rejects extra command fields', () => {
    for (const checkForUpdatesOnStartup of [false, true]) {
      const command = { type: COMMAND.saveUpdateCheck, checkForUpdatesOnStartup }
      expect(commandSchema.parse(command)).toEqual(command)
      expect(commandSchema.safeParse({ ...command, extra: true }).success).toBe(false)
      expect(
        globalSettingsSchema.parse({ version: 1, checkForUpdatesOnStartup })
          .checkForUpdatesOnStartup,
      ).toBe(checkForUpdatesOnStartup)
    }
    expect(commandSchema.safeParse({ type: COMMAND.saveUpdateCheck }).success).toBe(false)
    expect(
      commandSchema.safeParse({ type: COMMAND.saveUpdateCheck, checkForUpdatesOnStartup: 'true' })
        .success,
    ).toBe(false)
    expect(
      globalSettingsSchema.safeParse({ version: 1, checkForUpdatesOnStartup: 'true' }).success,
    ).toBe(false)
  })

  it('reuses Team validation and keeps repository settings separate from application settings', () => {
    const settings = { version: 1, team: defaultTeam() }
    expect(repositorySettingsSchema.parse(settings).team).toEqual(defaultTeam())
    expect(repositorySettingsSchema.safeParse({ ...settings, appearance: 'dark' }).success).toBe(
      false,
    )
    expect(
      repositorySettingsSchema.safeParse({ ...settings, team: { ...settings.team, members: [] } })
        .success,
    ).toBe(false)
  })

  it('rejects credentials, model hints, unsafe providers and duplicated IDs in YAML settings', () => {
    const profile = {
      id: 'profile',
      name: 'Provider',
      provider: { type: 'anthropic', baseUrl: 'https://models.example.invalid' },
    }
    expect(globalSettingsSchema.parse({ version: 1, providers: [profile] }).providers).toEqual([
      profile,
    ])
    for (const secret of ['apiKey', 'encryptedApiKey', 'token'])
      expect(
        globalSettingsSchema.safeParse({
          version: 1,
          providers: [{ ...profile, [secret]: 'synthetic-secret' }],
        }).success,
      ).toBe(false)
    expect(
      globalSettingsSchema.safeParse({
        version: 1,
        providers: [{ ...profile, models: ['model'] }],
      }).success,
    ).toBe(false)
    expect(
      globalSettingsSchema.safeParse({ version: 1, providers: [profile, profile] }).success,
    ).toBe(false)
    expect(
      globalSettingsSchema.safeParse({
        version: 1,
        providers: [
          {
            ...profile,
            provider: { type: 'anthropic', baseUrl: 'https://user:secret@example.invalid' },
          },
        ],
      }).success,
    ).toBe(false)
  })
})
