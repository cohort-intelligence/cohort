import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { geminiChildEnvironment } from '../../../../../src/main/agents/adapters/gemini/client'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Gemini child environment isolation', () => {
  it('normalizes keys on win32 without duplicate case-insensitive entries or ambient secret leaks', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const directory = 'C:\\CohortData\\gemini\\session-test'
    const env = geminiChildEnvironment(
      {
        Path: 'C:\\Windows\\System32',
        SystemRoot: 'C:\\Windows',
        windir: 'C:\\Windows',
        Temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
        LocalAppData: 'C:\\Users\\Alice\\AppData\\Local',
        GEMINI_API_KEY: 'ambient-gemini-key',
        GOOGLE_API_KEY: 'ambient-google-key',
        OPENAI_API_KEY: 'ambient-openai-key',
        AGY_ADC_AUTH: 'true',
        GOOGLE_APPLICATION_CREDENTIALS: 'C:\\secrets\\adc.json',
        DISPLAY: ':0',
        UNRELATED_SECRET: 'should-not-leak',
      },
      directory,
      {
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKey: 'selected-key',
        environment: { gemini_api_key: 'selected-key', custom_opt: 'v' },
      },
    )

    const keys = Object.keys(env)
    expect(new Set(keys.map((key) => key.toUpperCase())).size).toBe(keys.length)
    expect(env.GEMINI_API_KEY).toBe('selected-key')
    expect(env.GOOGLE_GEMINI_BASE_URL).toBe('https://generativelanguage.googleapis.com')
    expect(env.CUSTOM_OPT).toBe('v')
    expect(Object.hasOwn(env, 'gemini_api_key')).toBe(false)
    expect(Object.hasOwn(env, 'custom_opt')).toBe(false)
    expect(Object.hasOwn(env, 'SystemRoot')).toBe(false)
    expect(Object.hasOwn(env, 'windir')).toBe(false)
    expect(Object.hasOwn(env, 'Path')).toBe(false)
    expect(env.PATH).toBe('C:\\Windows\\System32')
    expect(env.SYSTEMROOT).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
    expect(env.GOOGLE_API_KEY).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.AGY_ADC_AUTH).toBeUndefined()
    expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(env.UNRELATED_SECRET).toBeUndefined()
    expect(env.DISPLAY).toBeUndefined()
    const home = join(directory, 'home')
    const temp = join(directory, 'temp')
    expect(env.HOME).toBe(home)
    expect(env.USERPROFILE).toBe(home)
    expect(env.APPDATA).toBe(join(home, 'Roaming'))
    expect(env.LOCALAPPDATA).toBe(join(home, 'Local'))
    expect(env.XDG_CONFIG_HOME).toBe(join(home, '.config'))
    expect(env.XDG_DATA_HOME).toBe(join(home, '.local', 'share'))
    expect(env.XDG_CACHE_HOME).toBe(join(home, '.cache'))
    expect(env.TEMP).toBe(temp)
    expect(env.TMP).toBe(temp)
    expect(env.TMPDIR).toBe(temp)
  })

  it('strips ambient secrets in OAuth mode when no API connection is provided', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env = geminiChildEnvironment(
      {
        PATH: 'C:\\Windows\\System32',
        GEMINI_API_KEY: 'ambient-gemini-key',
        GOOGLE_API_KEY: 'ambient-google-key',
        OPENAI_API_KEY: 'ambient-openai-key',
      },
      'C:\\CohortData\\gemini\\session-oauth',
    )
    expect(env.GEMINI_API_KEY).toBeUndefined()
    expect(env.GOOGLE_GEMINI_BASE_URL).toBeUndefined()
    expect(env.GOOGLE_API_KEY).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
  })

  it('retains desktop display and DBus variables on non-win32 while stripping ambient secrets', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const env = geminiChildEnvironment(
      {
        PATH: '/usr/bin',
        LANG: 'en_US.UTF-8',
        DISPLAY: ':0',
        WAYLAND_DISPLAY: 'wayland-0',
        XAUTHORITY: '/home/user/.Xauthority',
        XDG_RUNTIME_DIR: '/run/user/1000',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
        GEMINI_API_KEY: 'ambient-gemini-key',
        GOOGLE_API_KEY: 'ambient-google-key',
        OPENAI_API_KEY: 'ambient-openai-key',
      },
      '/tmp/cohort/gemini/session-linux',
    )
    expect(env.PATH).toBe('/usr/bin')
    expect(env.LANG).toBe('en_US.UTF-8')
    expect(env.DISPLAY).toBe(':0')
    expect(env.WAYLAND_DISPLAY).toBe('wayland-0')
    expect(env.XAUTHORITY).toBe('/home/user/.Xauthority')
    expect(env.XDG_RUNTIME_DIR).toBe('/run/user/1000')
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/run/user/1000/bus')
    expect(env.GEMINI_API_KEY).toBeUndefined()
    expect(env.GOOGLE_API_KEY).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
  })
})
