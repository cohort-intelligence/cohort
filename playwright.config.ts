import { defineConfig } from '@playwright/test'

process.env.COHORT_SKIP_QUIT_CONFIRMATION ??= '1'

export default defineConfig({
  testDir: './test/desktop',
  testMatch: '*.desktop.spec.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { headless: true },
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
})
