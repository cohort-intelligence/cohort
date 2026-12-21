import { join } from 'node:path'

export function modelAccountEnvironment(home: string): Record<string, string> {
  const isolated = {
    COHORT_DISABLE_UPDATE_CHECK: '1',
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    COPILOT_HOME: join(home, '.copilot'),
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !Object.hasOwn(isolated, entry[0].toUpperCase()) &&
        !/^(CURSOR_|GROK_|ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|COPILOT_|GITHUB_|GH_)/i.test(entry[0]),
    ),
  )
  return { ...env, ...isolated }
}
