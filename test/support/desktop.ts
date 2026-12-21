import { _electron as electron, test } from '@playwright/test'

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]>

export function isDesktopHeadless(): boolean {
  return test.info().project.use.headless !== false
}

export function desktopEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) result[name] = value
  }
  result.COHORT_TEST_HEADLESS = isDesktopHeadless() ? '1' : '0'
  return result
}

export function launchDesktop(options: LaunchOptions & { env: NodeJS.ProcessEnv }) {
  return electron.launch({ ...options, env: desktopEnvironment(options.env) })
}
